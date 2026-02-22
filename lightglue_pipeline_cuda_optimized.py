#!/usr/bin/env python3
"""
Optimized CUDA LightGlue pipeline that uses smart pair selection instead of brute force N×N matching.
Keeps the same output format as the original pipeline for compatibility.
"""

import os
import torch
import numpy as np
from pathlib import Path
import argparse
from collections import defaultdict
from tqdm import tqdm
import time
import json
import csv
import h5py
import logging
import gc
import traceback
import psutil
from typing import Generator, Tuple, List, Dict, Optional
from sklearn.metrics.pairwise import cosine_similarity
import faiss  # For efficient similarity search

# Import functions from the original pipeline that we'll reuse
from lightglue_pipeline_cuda import (
    setup_cuda_environment,
    setup_lightglue,
    setup_logging,
    log_memory_status,
    extract_features_cuda_batch,
    process_match_batch,
    save_checkpoint,
    filter_matches,
    build_scene_clusters,
    save_results_cuda
)

def extract_global_features(features_path: Path, image_names: List[str],
                          logger: Optional[logging.Logger] = None) -> np.ndarray:
    """
    Extract global features from local features for fast similarity search.
    Uses averaged descriptors as a simple but effective global representation.
    """
    if logger:
        logger.info("Extracting global features for similarity search...")
    else:
        print("📊 Extracting global features for similarity search...")

    global_features = []
    descriptor_dim = 256  # SuperPoint descriptors are always 256-dimensional

    with h5py.File(features_path, 'r') as f:
        for img_name in tqdm(image_names, desc="Computing global features"):
            if img_name in f:
                try:
                    # Get descriptors - shape should be [num_keypoints, 256]
                    descriptors = f[img_name]['descriptors'][:]

                    if logger:
                        logger.debug(f"{img_name}: descriptors shape = {descriptors.shape}")

                    if len(descriptors) > 0:
                        # Check shape is correct
                        if len(descriptors.shape) == 2:
                            # descriptors is [num_keypoints, descriptor_dim]
                            # Average pooling across all local descriptors (axis=0)
                            global_feat = np.mean(descriptors, axis=0)
                        elif len(descriptors.shape) == 1:
                            # If it's 1D, it might be a single descriptor
                            global_feat = descriptors
                        else:
                            if logger:
                                logger.warning(f"Unexpected descriptor shape for {img_name}: {descriptors.shape}")
                            global_feat = np.zeros(descriptor_dim, dtype=np.float32)

                        # Ensure it's the right dimension
                        if global_feat.shape[0] != descriptor_dim:
                            if logger:
                                logger.warning(f"Wrong descriptor dimension for {img_name}: {global_feat.shape[0]} vs {descriptor_dim}")
                            global_feat = np.zeros(descriptor_dim, dtype=np.float32)

                        # L2 normalize for cosine similarity
                        norm = np.linalg.norm(global_feat)
                        if norm > 0:
                            global_feat = global_feat / norm
                        else:
                            global_feat = np.zeros(descriptor_dim, dtype=np.float32)
                    else:
                        # No descriptors found for this image
                        if logger:
                            logger.warning(f"No descriptors for {img_name}")
                        global_feat = np.zeros(descriptor_dim, dtype=np.float32)

                except Exception as e:
                    if logger:
                        logger.warning(f"Error processing {img_name}: {e}")
                    global_feat = np.zeros(descriptor_dim, dtype=np.float32)
            else:
                # If image not found in HDF5
                if logger:
                    logger.warning(f"Image {img_name} not found in features file")
                global_feat = np.zeros(descriptor_dim, dtype=np.float32)

            # Final sanity check - ensure it's a 1D array of size 256
            global_feat = np.asarray(global_feat).flatten()
            if global_feat.shape[0] != descriptor_dim:
                if logger:
                    logger.error(f"Failed to get correct shape for {img_name}: {global_feat.shape}")
                global_feat = np.zeros(descriptor_dim, dtype=np.float32)

            global_features.append(global_feat)

    # Convert to numpy array with consistent shape
    try:
        global_features_array = np.vstack(global_features).astype(np.float32)
    except Exception as e:
        if logger:
            logger.error(f"Failed to stack global features: {e}")
            logger.error(f"Shapes: {[gf.shape for gf in global_features[:5]]}...")  # Show first few shapes
        raise

    if logger:
        logger.info(f"Extracted global features with shape: {global_features_array.shape}")

    return global_features_array

def find_candidate_pairs_faiss(global_features: np.ndarray, image_names: List[str],
                               k_neighbors: int = 50,
                               logger: Optional[logging.Logger] = None) -> List[Tuple[str, str]]:
    """
    Use FAISS for efficient k-NN search to find candidate pairs.
    Each image will be matched with its k most similar neighbors.
    """
    n_images = len(image_names)

    if logger:
        logger.info(f"Finding top-{k_neighbors} candidates for each image using FAISS...")
    else:
        print(f"🔍 Finding top-{k_neighbors} candidates for each image using FAISS...")

    # Build FAISS index
    dimension = global_features.shape[1]
    index = faiss.IndexFlatIP(dimension)  # Inner product = cosine similarity for normalized vectors
    index.add(global_features)

    # Search for k+1 neighbors (including self)
    distances, indices = index.search(global_features, min(k_neighbors + 1, n_images))

    # Generate unique pairs
    pairs_set = set()
    for i in range(n_images):
        for j_idx in range(1, min(k_neighbors + 1, indices.shape[1])):  # Skip self (index 0)
            j = indices[i, j_idx]
            if j != i and j < n_images:  # Valid neighbor
                # Add pair in canonical order (smaller index first)
                pair = (min(i, j), max(i, j))
                pairs_set.add(pair)

    # Convert to list of image name pairs
    candidate_pairs = [
        (image_names[i], image_names[j])
        for i, j in sorted(pairs_set)
    ]

    if logger:
        logger.info(f"Selected {len(candidate_pairs):,} candidate pairs (from {n_images * (n_images-1) // 2:,} possible)")
        reduction = 100 * (1 - len(candidate_pairs) / (n_images * (n_images-1) // 2))
        logger.info(f"Reduction: {reduction:.1f}% fewer pairs to process")
    else:
        total_possible = n_images * (n_images-1) // 2
        print(f"📉 Selected {len(candidate_pairs):,} candidate pairs (from {total_possible:,} possible)")
        print(f"   Reduction: {100 * (1 - len(candidate_pairs) / total_possible):.1f}%")

    return candidate_pairs

def find_candidate_pairs_similarity(global_features: np.ndarray, image_names: List[str],
                                   similarity_threshold: float = 0.7,
                                   logger: Optional[logging.Logger] = None) -> List[Tuple[str, str]]:
    """
    Alternative: Use similarity threshold instead of fixed k neighbors.
    Returns all pairs with similarity above threshold.
    """
    n_images = len(image_names)

    if logger:
        logger.info(f"Finding pairs with similarity > {similarity_threshold}...")
    else:
        print(f"🔍 Finding pairs with similarity > {similarity_threshold}...")

    # Compute pairwise similarities
    similarities = cosine_similarity(global_features)

    # Find pairs above threshold
    candidate_pairs = []
    for i in range(n_images):
        for j in range(i + 1, n_images):
            if similarities[i, j] > similarity_threshold:
                candidate_pairs.append((image_names[i], image_names[j]))

    if logger:
        logger.info(f"Selected {len(candidate_pairs):,} candidate pairs")
    else:
        print(f"📉 Selected {len(candidate_pairs):,} candidate pairs")

    return candidate_pairs

def adaptive_pair_selection(features_path: Path, image_names: List[str],
                           initial_k: int = 20, expansion_k: int = 10,
                           max_iterations: int = 3,
                           logger: Optional[logging.Logger] = None) -> Generator[Tuple[str, str], None, None]:
    """
    Adaptive strategy: Start with few neighbors, expand based on matching success.
    Yields pairs progressively, allowing for early termination.
    """
    if logger:
        logger.info("Using adaptive pair selection strategy...")
    else:
        print("🎯 Using adaptive pair selection strategy...")

    # Extract global features
    global_features = extract_global_features(features_path, image_names, logger)

    # Build FAISS index
    dimension = global_features.shape[1]
    index = faiss.IndexFlatIP(dimension)
    index.add(global_features)

    n_images = len(image_names)
    processed_pairs = set()

    # Iterative expansion
    current_k = initial_k
    for iteration in range(max_iterations):
        if logger:
            logger.info(f"Iteration {iteration + 1}: k={current_k}")
        else:
            print(f"🔄 Iteration {iteration + 1}: k={current_k}")

        # Search for k neighbors
        _, indices = index.search(global_features, min(current_k + 1, n_images))

        # Generate new pairs for this iteration
        new_pairs = []
        for i in range(n_images):
            for j_idx in range(1, min(current_k + 1, indices.shape[1])):
                j = indices[i, j_idx]
                if j != i and j < n_images:
                    pair = (min(i, j), max(i, j))
                    if pair not in processed_pairs:
                        processed_pairs.add(pair)
                        new_pairs.append((image_names[pair[0]], image_names[pair[1]]))

        # Yield new pairs
        if logger:
            logger.info(f"  Generated {len(new_pairs)} new pairs")
        for pair in new_pairs:
            yield pair

        # Expand k for next iteration
        current_k += expansion_k

def match_pairs_with_candidates(matcher, device, features_path: Path,
                               candidate_pairs: List[Tuple[str, str]],
                               batch_size: int = 32,
                               output_dir: Optional[Path] = None,
                               logger: Optional[logging.Logger] = None) -> List[Dict]:
    """
    Match only the candidate pairs instead of all N×N pairs.
    """
    if logger:
        logger.info(f"Matching {len(candidate_pairs):,} candidate pairs...")
    else:
        print(f"🎯 Matching {len(candidate_pairs):,} candidate pairs...")

    all_matches = []

    # Setup checkpoint file if output_dir provided
    checkpoint_file = None
    checkpoint_interval = 5000  # Save every 5k pairs
    if output_dir:
        checkpoint_file = output_dir / "matching_checkpoint_optimized.csv"

    with h5py.File(features_path, 'r') as f:
        pbar = tqdm(total=len(candidate_pairs), desc="Matching candidate pairs")

        batch_pairs = []
        pairs_processed = 0

        for pair in candidate_pairs:
            batch_pairs.append(pair)

            # Process when batch is full
            if len(batch_pairs) >= batch_size:
                batch_matches = process_match_batch(
                    matcher, device, f, batch_pairs, logger
                )
                all_matches.extend(batch_matches)
                pairs_processed += len(batch_pairs)

                # Save checkpoint
                if checkpoint_file and pairs_processed % checkpoint_interval == 0:
                    save_checkpoint(all_matches, checkpoint_file, logger)

                # Update progress
                pbar.update(len(batch_pairs))

                # Clear batch
                batch_pairs = []

                # Periodic memory cleanup
                if pairs_processed % (batch_size * 100) == 0:
                    torch.cuda.empty_cache()
                    gc.collect()

        # Process remaining pairs
        if batch_pairs:
            batch_matches = process_match_batch(
                matcher, device, f, batch_pairs, logger
            )
            all_matches.extend(batch_matches)
            pbar.update(len(batch_pairs))

        pbar.close()

    # Final checkpoint save
    if checkpoint_file:
        save_checkpoint(all_matches, checkpoint_file, logger)

    return all_matches

def main():
    parser = argparse.ArgumentParser(description="Optimized CUDA LightGlue with smart pair selection")
    parser.add_argument("--image_dir", default="images", help="Image directory")
    parser.add_argument("--output_dir", default="outputs/lightglue_cuda_optimized", help="Output directory")
    parser.add_argument("--min_matches", type=int, default=50, help="Minimum matches for clustering")
    parser.add_argument("--min_confidence", type=float, default=0.5, help="Minimum confidence")
    parser.add_argument("--feature_batch_size", type=int, default=16, help="Feature extraction batch size")
    parser.add_argument("--match_batch_size", type=int, default=32, help="Matching batch size")
    parser.add_argument("--max_images", type=int, default=None, help="Limit number of images")

    # Optimization strategy parameters
    parser.add_argument("--strategy", choices=["knn", "threshold", "adaptive"], default="knn",
                       help="Pair selection strategy")
    parser.add_argument("--k_neighbors", type=int, default=50,
                       help="Number of neighbors for kNN strategy")
    parser.add_argument("--similarity_threshold", type=float, default=0.7,
                       help="Similarity threshold for threshold strategy")
    parser.add_argument("--skip_faiss", action="store_true",
                       help="Use sklearn instead of FAISS (slower but no extra dependency)")

    args = parser.parse_args()

    # Setup output directory and logging
    output_dir = Path(args.output_dir)
    logger = setup_logging(output_dir)

    logger.info("🚀 Optimized LightGlue CUDA Pipeline")
    logger.info("=" * 60)

    # Log initial memory status
    log_memory_status(logger, "Start")

    # Setup
    extractor, matcher, device = setup_lightglue()
    if extractor is None:
        logger.error("Failed to setup LightGlue")
        return

    # Get images
    image_dir = Path(args.image_dir)
    image_paths = list(image_dir.glob('*.jpg'))

    if args.max_images:
        image_paths = image_paths[:args.max_images]
        logger.info(f"Processing first {args.max_images} images")

    logger.info(f"Found {len(image_paths)} images")

    start_time = time.time()

    try:
        # Step 1: Feature Extraction (same as original)
        logger.info("\n🔧 Step 1: Feature Extraction")
        features_path, processed_images = extract_features_cuda_batch(
            extractor, device, image_paths, args.feature_batch_size, args.output_dir, logger
        )

        # Log memory after features
        log_memory_status(logger, "After feature extraction")

        # Step 2: Smart Pair Selection (NEW!)
        logger.info("\n🔧 Step 2: Smart Pair Selection")

        # Extract global features
        global_features = extract_global_features(features_path, processed_images, logger)

        # Select candidates based on strategy
        if args.strategy == "knn":
            if args.skip_faiss:
                # Fallback to sklearn if FAISS not available
                logger.info("Using sklearn for kNN (slower than FAISS)")
                from sklearn.neighbors import NearestNeighbors
                nbrs = NearestNeighbors(n_neighbors=min(args.k_neighbors + 1, len(processed_images)),
                                       metric='cosine')
                nbrs.fit(global_features)
                distances, indices = nbrs.kneighbors(global_features)

                pairs_set = set()
                for i in range(len(processed_images)):
                    for j_idx in range(1, indices.shape[1]):
                        j = indices[i, j_idx]
                        if j != i:
                            pair = (min(i, j), max(i, j))
                            pairs_set.add(pair)

                candidate_pairs = [(processed_images[i], processed_images[j])
                                  for i, j in sorted(pairs_set)]
            else:
                candidate_pairs = find_candidate_pairs_faiss(
                    global_features, processed_images, args.k_neighbors, logger
                )

        elif args.strategy == "threshold":
            candidate_pairs = find_candidate_pairs_similarity(
                global_features, processed_images, args.similarity_threshold, logger
            )

        elif args.strategy == "adaptive":
            # For adaptive, we'll process in iterations
            logger.info("Using adaptive strategy - will process in iterations")
            candidate_pairs = list(adaptive_pair_selection(
                features_path, processed_images, initial_k=20, expansion_k=10, logger=logger
            ))

        # Step 3: Match only candidate pairs
        logger.info("\n🔧 Step 3: CUDA Matching (Optimized)")
        all_matches = match_pairs_with_candidates(
            matcher, device, features_path, candidate_pairs,
            args.match_batch_size, output_dir, logger
        )

        # Log memory after matching
        log_memory_status(logger, "After matching")

        elapsed_time = time.time() - start_time

        # Step 4: Filtering & Clustering (same as original)
        logger.info("\n🔧 Step 4: Filtering & Clustering")
        filtered_matches = filter_matches(all_matches, args.min_matches, args.min_confidence)
        clusters = build_scene_clusters(filtered_matches)

        # Step 5: Save results
        logger.info("\n🔧 Step 5: Saving Results")
        save_results_cuda(all_matches, filtered_matches, clusters, args, elapsed_time, args.output_dir)

        # Final summary
        logger.info(f"\n🎯 Optimized CUDA Processing Complete!")
        logger.info(f"   ⏱️  Total time: {elapsed_time:.1f}s")
        logger.info(f"   🚀 Speed: {len(candidate_pairs) / elapsed_time:.1f} pairs/second")
        logger.info(f"   📉 Processed: {len(candidate_pairs):,} pairs (vs {len(processed_images) * (len(processed_images)-1) // 2:,} brute force)")
        logger.info(f"   🎭 Scene matches: {len(filtered_matches)}")
        logger.info(f"   🗂️  Scene clusters: {len(clusters)}")

        if clusters:
            cluster_sizes = [len(c) for c in clusters]
            logger.info(f"   📈 Largest cluster: {max(cluster_sizes)} images")

        # Final memory status
        log_memory_status(logger, "End")

    except Exception as e:
        logger.error(f"Pipeline failed: {e}")
        logger.error(traceback.format_exc())
        raise

if __name__ == "__main__":
    main()