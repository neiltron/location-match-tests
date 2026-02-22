#!/bin/bash

# Optimized CUDA LightGlue Pipeline Runner
# Uses smart pair selection instead of brute force N×N matching

set -e

# Configuration
IMAGE_DIR="images"
OUTPUT_DIR="outputs/lightglue_cuda_optimized"
LOG_FILE="cuda_optimized_$(date +%Y%m%d_%H%M%S).log"

# Color output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo -e "${GREEN}🚀 Optimized LightGlue CUDA Pipeline${NC}"
echo "======================================"

# Verify CUDA setup
echo -e "${GREEN}🔧 Verifying CUDA setup...${NC}"
uv run python -c "import torch; print(f'CUDA available: {torch.cuda.is_available()}')"

if ! uv run python -c "import torch; exit(0 if torch.cuda.is_available() else 1)"; then
    echo -e "${RED}❌ CUDA not available!${NC}"
    exit 1
fi

# Count images
IMAGE_COUNT=$(find $IMAGE_DIR -name "*.jpg" | wc -l)
echo -e "${GREEN}📁 Found $IMAGE_COUNT images${NC}"

# Configuration presets
MODE=${1:-"knn"}
MAX_IMAGES=${2:-""}

case $MODE in
    "knn")
        echo -e "${YELLOW}🔍 Using k-NN strategy (default)${NC}"
        STRATEGY="knn"
        K_NEIGHBORS=50
        EXTRA_ARGS="--k_neighbors $K_NEIGHBORS"
        ;;
    "knn-large")
        echo -e "${YELLOW}🔍 Using k-NN with more neighbors${NC}"
        STRATEGY="knn"
        K_NEIGHBORS=100
        EXTRA_ARGS="--k_neighbors $K_NEIGHBORS"
        ;;
    "threshold")
        echo -e "${YELLOW}🎯 Using similarity threshold strategy${NC}"
        STRATEGY="threshold"
        THRESHOLD=0.7
        EXTRA_ARGS="--similarity_threshold $THRESHOLD"
        ;;
    "adaptive")
        echo -e "${YELLOW}🎯 Using adaptive strategy${NC}"
        STRATEGY="adaptive"
        EXTRA_ARGS=""
        ;;
    *)
        echo -e "${RED}❌ Unknown mode: $MODE${NC}"
        echo "Usage: $0 [knn|knn-large|threshold|adaptive] [max_images]"
        echo ""
        echo "Strategies:"
        echo "  knn        - k-nearest neighbors (k=50)"
        echo "  knn-large  - k-nearest neighbors (k=100)"
        echo "  threshold  - similarity threshold (0.7)"
        echo "  adaptive   - adaptive expansion"
        exit 1
        ;;
esac

# Build command
CMD="uv run python lightglue_pipeline_cuda_optimized.py"
CMD="$CMD --image_dir $IMAGE_DIR"
CMD="$CMD --output_dir $OUTPUT_DIR"
CMD="$CMD --strategy $STRATEGY"
CMD="$CMD $EXTRA_ARGS"
CMD="$CMD --min_matches 30"
CMD="$CMD --min_confidence 0.4"
CMD="$CMD --feature_batch_size 16"
CMD="$CMD --match_batch_size 32"

if [[ -n "$MAX_IMAGES" ]]; then
    CMD="$CMD --max_images $MAX_IMAGES"
    echo -e "${YELLOW}📊 Processing first $MAX_IMAGES images${NC}"
fi

# Estimate reduction
if [[ -n "$MAX_IMAGES" ]]; then
    N=$MAX_IMAGES
else
    N=$IMAGE_COUNT
fi

TOTAL_PAIRS=$((N * (N - 1) / 2))

if [[ "$STRATEGY" == "knn" ]]; then
    # Rough estimate: each image connects to k neighbors
    ESTIMATED_PAIRS=$((N * K_NEIGHBORS / 2))
    if [[ $ESTIMATED_PAIRS -gt $TOTAL_PAIRS ]]; then
        ESTIMATED_PAIRS=$TOTAL_PAIRS
    fi
else
    # For threshold/adaptive, harder to estimate
    ESTIMATED_PAIRS=$((N * 50 / 2))  # Rough guess
fi

REDUCTION=$((100 * (TOTAL_PAIRS - ESTIMATED_PAIRS) / TOTAL_PAIRS))

echo ""
echo -e "${GREEN}📋 Configuration:${NC}"
echo "  Strategy: $STRATEGY"
if [[ "$STRATEGY" == "knn" ]]; then
    echo "  k neighbors: $K_NEIGHBORS"
elif [[ "$STRATEGY" == "threshold" ]]; then
    echo "  Similarity threshold: $THRESHOLD"
fi
echo "  Images: ${MAX_IMAGES:-all ($IMAGE_COUNT)}"
echo "  Brute force pairs: $TOTAL_PAIRS"
echo "  Estimated pairs: ~$ESTIMATED_PAIRS"
echo -e "  ${GREEN}Reduction: ~$REDUCTION%${NC}"
echo "  Output: $OUTPUT_DIR"
echo "  Log: $LOG_FILE"
echo ""

# Confirm before starting
read -p "Continue? (y/N): " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo -e "${YELLOW}Cancelled.${NC}"
    exit 0
fi

# Start processing
echo -e "${GREEN}🚀 Starting optimized processing...${NC}"
echo "Command: $CMD"
echo ""

# Run with logging
mkdir -p "$(dirname "$LOG_FILE")"
$CMD 2>&1 | tee "$LOG_FILE"

echo ""
echo -e "${GREEN}✅ Optimized pipeline complete! Results in $OUTPUT_DIR${NC}"