DATA=images
OUT=out
K=50
mkdir -p "$OUT"

# Make a list of image paths as HLoc sees them (relative to DATA)
uv run python - <<'PY'
from pathlib import Path
root = Path("images")
paths = [p.relative_to(root).as_posix()
         for p in root.rglob("*") if p.suffix.lower() in {".jpg",".jpeg",".png",".bmp",".tif",".tiff"}]
(Path("out")/ "images.txt").write_text("\n".join(sorted(paths)))
print(f"wrote {len(paths)} entries to out/images.txt")
PY

# Create top-K retrieval pairs
uv run python -m hloc.pairs_from_retrieval \
  --descriptors out/global-feats-netvlad.h5 \
  --db_list out/images.txt \
  --query_list out/images.txt \
  --num_matched $K \
  --output out/pairs-top${K}.txt

