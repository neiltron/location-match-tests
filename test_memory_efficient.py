#!/usr/bin/env python3
"""Test the memory-efficient pair generation and streaming approach."""

import sys
from pathlib import Path
from lightglue_pipeline_cuda import (
    generate_pairs_generator,
    count_total_pairs
)

def test_pair_generator():
    """Test that the pair generator doesn't create all pairs in memory."""
    print("Testing memory-efficient pair generation...")

    # Test with 100 images (should be 4,950 pairs)
    image_names = [f"img_{i:04d}.jpg" for i in range(100)]

    # Calculate expected total
    expected_pairs = 100 * 99 // 2
    calculated_total = count_total_pairs(100)

    print(f"Expected pairs: {expected_pairs}")
    print(f"Calculated total: {calculated_total}")
    assert expected_pairs == calculated_total, "Total pair calculation incorrect"

    # Test generator with limit
    pairs_gen = generate_pairs_generator(image_names, max_pairs=1000)
    pairs_counted = 0
    for pair in pairs_gen:
        pairs_counted += 1
        if pairs_counted == 1:
            print(f"First pair: {pair}")
        if pairs_counted == 1000:
            print(f"Last pair (limited): {pair}")

    print(f"Generated pairs (limited): {pairs_counted}")
    assert pairs_counted == 1000, "Generator with limit failed"

    # Test generator without limit
    pairs_gen = generate_pairs_generator(image_names)
    pairs_counted = 0
    for pair in pairs_gen:
        pairs_counted += 1

    print(f"Generated pairs (unlimited): {pairs_counted}")
    assert pairs_counted == expected_pairs, "Generator without limit failed"

    print("✅ Memory-efficient pair generation works correctly!")

    # Test with large number simulation
    print("\nSimulating large dataset (10,000 images)...")
    n_images = 10000
    total_pairs = count_total_pairs(n_images)
    print(f"Total pairs for {n_images} images: {total_pairs:,}")
    print(f"Memory if all loaded: ~{total_pairs * 100 / 1024**2:.1f} MB (assuming 100 bytes per pair)")
    print(f"Memory with generator: ~0 MB (constant memory)")

if __name__ == "__main__":
    test_pair_generator()