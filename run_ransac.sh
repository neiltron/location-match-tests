uv run python - <<'PY'
import h5py, csv, numpy as np, cv2
from pathlib import Path
from tqdm import tqdm
from hloc.utils.parsers import names_to_pair

OUT = Path("out")
FEATS = OUT/"feats-superpoint-n4096-r1024.h5"  # from your extract log
MATCH = OUT/"feats-superpoint-n4096-r1024_matches-superpoint-lightglue_pairs-top50.h5"
PAIRS = OUT/"pairs-top50.txt"

feat = h5py.File(FEATS, "r")
match = h5py.File(MATCH, "r")

def kpts(name): return np.array(feat[name]["keypoints"])

keep = []
for line in tqdm(open(PAIRS)):
    a,b = line.strip().split()
    key = names_to_pair(a,b)
    if key not in match:
        continue
    m0 = np.asarray(match[key]["matches0"])
    if m0.ndim == 0 or (m0 < 0).all():
        continue

    xa, xb = kpts(a), kpts(b)
    good = np.where(m0 >= 0)[0]
    if good.size < 50:  # prefilter before RANSAC (tuneable)
        continue

    pts1 = xa[good][:,[0,1]].astype(np.float32)
    pts2 = xb[m0[good]][:,[0,1]].astype(np.float32)

    # General case: estimate Fundamental matrix
    F, inl = cv2.findFundamentalMat(pts1, pts2, cv2.FM_RANSAC,
                                    ransacReprojThreshold=3.0,
                                    confidence=0.999, maxIters=10000)
    if F is None or inl is None:
        continue
    inl = inl.ravel().astype(bool)
    ninl = int(inl.sum()); ratio = ninl / len(pts1)

    # Accept only overlapping pairs
    if ninl >= 40 and ratio >= 0.35:   # thresholds to tune
        conf = ninl * ratio
        keep.append((a,b,ninl,round(ratio,3),round(conf,1)))

with open(OUT/"overlap_pairs.tsv","w",newline="") as f:
    w = csv.writer(f, delimiter="\t")
    w.writerow(["img_a","img_b","inliers","inlier_ratio","overlap_conf"])
    w.writerows(keep)

print("Kept", len(keep), "overlapping pairs →", OUT/"overlap_pairs.tsv")
PY

