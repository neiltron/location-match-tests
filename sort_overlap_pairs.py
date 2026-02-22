#!/usr/bin/env python3
"""
Sort overlap pairs TSV file by confidence score (descending).
"""

import pandas as pd
import argparse
from pathlib import Path

def sort_overlap_pairs(input_file: Path, output_file: Path, sort_column: str = 'overlap_conf'):
    """
    Read TSV file with overlap pairs and sort by specified column.

    Args:
        input_file: Input TSV file path
        output_file: Output sorted TSV file path
        sort_column: Column to sort by (default: 'overlap_conf')
    """
    print(f"Reading overlap pairs from: {input_file}")

    # Read TSV file
    df = pd.read_csv(input_file, sep='\t')

    print(f"Loaded {len(df)} pairs")
    print(f"Columns: {', '.join(df.columns)}")

    # Check if sort column exists
    if sort_column not in df.columns:
        print(f"Warning: Column '{sort_column}' not found. Available columns: {', '.join(df.columns)}")
        return

    # Sort by confidence (descending)
    df_sorted = df.sort_values(by=sort_column, ascending=False)

    # Save sorted file
    df_sorted.to_csv(output_file, sep='\t', index=False)
    print(f"Saved sorted pairs to: {output_file}")

    # Print statistics
    print("\n📊 Statistics:")
    print(f"Total pairs: {len(df_sorted)}")
    print(f"Max {sort_column}: {df_sorted[sort_column].max():.1f}")
    print(f"Min {sort_column}: {df_sorted[sort_column].min():.1f}")
    print(f"Mean {sort_column}: {df_sorted[sort_column].mean():.1f}")
    print(f"Median {sort_column}: {df_sorted[sort_column].median():.1f}")

    # Show top 10 pairs
    print(f"\n🔝 Top 10 pairs by {sort_column}:")
    print("-" * 80)
    for idx, row in df_sorted.head(10).iterrows():
        print(f"{row['img_a']:30s} <-> {row['img_b']:30s} | "
              f"inliers: {int(row['inliers']):4d} | "
              f"ratio: {row['inlier_ratio']:.3f} | "
              f"conf: {row[sort_column]:6.1f}")

    # Show distribution
    print(f"\n📈 Distribution of {sort_column}:")
    percentiles = [0, 25, 50, 75, 90, 95, 99, 100]
    for p in percentiles:
        val = df_sorted[sort_column].quantile(p/100)
        print(f"  {p:3d}th percentile: {val:8.1f}")

    # Count high-confidence pairs
    thresholds = [100, 200, 500, 1000]
    print(f"\n📊 Pairs above confidence thresholds:")
    for thresh in thresholds:
        count = len(df_sorted[df_sorted[sort_column] >= thresh])
        percentage = 100 * count / len(df_sorted)
        print(f"  >= {thresh:4d}: {count:6d} pairs ({percentage:5.1f}%)")

def main():
    parser = argparse.ArgumentParser(description="Sort overlap pairs by confidence")
    parser.add_argument("--input", default="out/overlap_pairs.tsv",
                       help="Input TSV file")
    parser.add_argument("--output", default="out/overlap_pairs_sorted.tsv",
                       help="Output sorted TSV file")
    parser.add_argument("--sort-by", default="overlap_conf",
                       choices=["overlap_conf", "inliers", "inlier_ratio"],
                       help="Column to sort by")

    args = parser.parse_args()

    input_file = Path(args.input)
    output_file = Path(args.output)

    if not input_file.exists():
        print(f"Error: Input file not found: {input_file}")
        return

    sort_overlap_pairs(input_file, output_file, args.sort_by)

if __name__ == "__main__":
    main()