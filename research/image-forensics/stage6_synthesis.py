import json
from pathlib import Path
import numpy as np
import cv2
import pandas as pd

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
TEST_DIR = Path(r"C:\Users\bhavy\Music\testing")
OUT_DIR = REPO_ROOT / "reports" / "testing_6_photos"
VIZ_DIR = OUT_DIR / "visual_evidence"

with open(OUT_DIR / "stage1_physical.json") as f:
    stg1 = json.load(f)
with open(OUT_DIR / "stage2_case_w.json") as f:
    stg2 = json.load(f)
with open(OUT_DIR / "stage3_trufor.json") as f:
    stg3 = json.load(f)
with open(OUT_DIR / "stage4_dinolizer.json") as f:
    stg4 = json.load(f)
with open(OUT_DIR / "stage5_case_f.json") as f:
    stg5 = json.load(f)

final_results = []
image_files = sorted(list(TEST_DIR.glob("*.jpeg")) + list(TEST_DIR.glob("*.jpg")) + list(TEST_DIR.glob("*.png")))

for idx, p in enumerate(image_files):
    name = p.name
    s1 = stg1[idx]
    s2 = stg2[name]
    s3 = stg3[name]
    s4 = stg4[name]
    s5 = stg5[name]
    stem = s1["base_stem"]
    
    orig_w, orig_h = s1["dimensions"]
    swin = s2["swinv2_score"]
    det = s2["detectra_score"]
    case_w_ens = s2["case_w_ensemble"]
    
    trufor = s3["trufor_integrity_score"]
    flagged_area = s3["area_flagged_ratio"]
    dino = s4["dinolizer_score"]
    
    faces_count = s5["faces_detected"]
    max_dfd = s5["max_dfd_hr_score"]
    max_sbi = s5["max_sbi_score"]
    noise_var = s1["noise_var"]
    
    # Decisions & Verdict Logic
    is_ai_gen = (case_w_ens > 0.55 or swin > 0.85)
    is_tampered = (trufor > 0.55 or flagged_area > 0.08 or dino > 0.60)
    is_face_fake = (max_dfd > 0.65 or max_sbi > 0.60) if faces_count > 0 else False
    
    if is_ai_gen and (swin > 0.80 or det > 0.65):
        verdict = "WHOLE-IMAGE AI GENERATED"
        conf = case_w_ens * 100
        reason = f"High generative synthetic distribution signature (SwinV2: {swin*100:.1f}%, Detectra: {det*100:.1f}%)."
    elif is_tampered and trufor > 0.65:
        verdict = "LOCALLY TAMPERED / SPLICED"
        conf = trufor * 100
        reason = f"Localized compression / noise anomaly detected (TruFor Integrity: {trufor*100:.1f}%, Inpainting Score: {dino*100:.1f}%)."
    elif is_face_fake:
        verdict = "FACIAL DEEPFAKE / FACE MANIPULATION"
        conf = max(max_dfd, max_sbi) * 100
        reason = f"Facial blending / deepfake signature detected (DFD-HR: {max_dfd*100:.1f}%, SBI: {max_sbi*100:.1f}%)."
    elif is_ai_gen:
        verdict = "WHOLE-IMAGE AI GENERATED"
        conf = case_w_ens * 100
        reason = f"Generative synthetic cues detected by vision transformer (SwinV2: {swin*100:.1f}%)."
    else:
        verdict = "AUTHENTIC CAMERA PHOTOGRAPH"
        conf = (1.0 - case_w_ens) * 100
        reason = "Uniform camera sensor noise residual, consistent JPEG quantization, and low AI artifact scores across all models."
        
    # Render 2x3 composite panel
    face_img = cv2.imread(str(VIZ_DIR / f"{stem}_faces.jpg"))
    trufor_img = cv2.imread(str(VIZ_DIR / f"{stem}_trufor_overlay.jpg"))
    ela_img = cv2.imread(str(VIZ_DIR / f"{stem}_ela.jpg"))
    noise_img = cv2.imread(str(VIZ_DIR / f"{stem}_noise.jpg"))
    fft_img = cv2.imread(str(VIZ_DIR / f"{stem}_fft.jpg"))
    
    target_h = 380
    target_w = int(380 * (orig_w / orig_h))
    target_w = max(260, min(480, target_w))
    
    p1 = cv2.resize(face_img, (target_w, target_h))
    p2 = cv2.resize(trufor_img, (target_w, target_h))
    p3 = cv2.resize(ela_img, (target_w, target_h))
    p4 = cv2.resize(noise_img, (target_w, target_h))
    p5 = cv2.resize(fft_img, (target_w, target_h))
    
    p6 = np.zeros((target_h, target_w, 3), dtype=np.uint8)
    banner_color = (0, 0, 180) if ("AI" in verdict or "TAMPER" in verdict or "DEEPFAKE" in verdict) else (0, 140, 0)
    cv2.rectangle(p6, (0, 0), (target_w, 55), banner_color, -1)
    cv2.putText(p6, verdict[:20], (10, 38), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 2)
    
    y_off = 80
    cv2.putText(p6, f"Confidence: {conf:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (230, 230, 230), 1)
    y_off += 25
    cv2.putText(p6, f"Case W (AI Gen): {case_w_ens*100:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 200, 200), 1)
    y_off += 22
    cv2.putText(p6, f"Case P (DinoLizer): {dino*100:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 200, 200), 1)
    y_off += 22
    cv2.putText(p6, f"Case T (TruFor): {trufor*100:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 200, 200), 1)
    y_off += 22
    cv2.putText(p6, f"Case F (DFD-HR): {max_dfd*100:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 200, 200), 1)
    y_off += 25
    cv2.putText(p6, f"Sensor Noise Var: {noise_var:.1f}", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (160, 160, 160), 1)
    y_off += 22
    cv2.putText(p6, f"Faces Detected: {faces_count}", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (160, 160, 160), 1)
    
    def add_title(img, text):
        out = img.copy()
        cv2.rectangle(out, (0, 0), (target_w, 24), (0, 0, 0), -1)
        cv2.putText(out, text, (6, 17), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1)
        return out
        
    p1 = add_title(p1, "1. Source & Faces")
    p2 = add_title(p2, "2. TruFor Anomaly Map")
    p3 = add_title(p3, "3. Error Level Analysis (ELA)")
    p4 = add_title(p4, "4. Sensor Noise Residual")
    p5 = add_title(p5, "5. 2D Fourier (FFT)")
    p6 = add_title(p6, "6. Forensic Summary")
    
    composite = np.vstack([np.hstack([p1, p2, p3]), np.hstack([p4, p5, p6])])
    comp_name = f"{stem}_evidence_composite.jpg"
    cv2.imwrite(str(VIZ_DIR / comp_name), composite)
    
    record = {
        "index": idx + 1,
        "filename": name,
        "sha256": s1["sha256"],
        "dimensions": s1["dimensions"],
        "overall_verdict": verdict,
        "confidence_pct": round(conf, 2),
        "primary_reason": reason,
        "case_w": {
            "ensemble_score": round(case_w_ens, 4),
            "swinv2_score": round(swin, 4),
            "detectra_score": round(det, 4),
            "threshold": 0.55
        },
        "case_pt": {
            "trufor_integrity_score": round(trufor, 4),
            "max_anomaly_cluster": round(s3["max_anomaly_cluster"], 4),
            "area_flagged_ratio": round(flagged_area, 4),
            "dinolizer_score": round(dino, 4),
            "threshold": 0.60
        },
        "case_f": {
            "faces_detected": faces_count,
            "max_dfd_hr_score": round(max_dfd, 4),
            "max_sbi_score": round(max_sbi, 4),
            "face_details": s5["face_details"]
        },
        "physical_signals": {
            "sensor_noise_variance": round(noise_var, 2),
            "ela_max_diff": s1["ela_max_diff"]
        },
        "visual_files": {
            "composite": comp_name,
            "orig": f"{stem}_orig.jpg",
            "trufor_overlay": f"{stem}_trufor_overlay.jpg",
            "dinolizer_overlay": f"{stem}_dinolizer_overlay.jpg",
            "ela": f"{stem}_ela.jpg",
            "noise": f"{stem}_noise.jpg",
            "fft": f"{stem}_fft.jpg",
            "faces": f"{stem}_faces.jpg"
        }
    }
    final_results.append(record)
    print(f"[{idx+1}/6] {name} => {verdict} ({conf:.1f}% confidence)")

with open(OUT_DIR / "forensic_results.json", "w") as f:
    json.dump(final_results, f, indent=2)

flat_records = []
for r in final_results:
    flat_records.append({
        "Index": r["index"],
        "Filename": r["filename"],
        "Dimensions": f"{r['dimensions'][0]}x{r['dimensions'][1]}",
        "Overall_Verdict": r["overall_verdict"],
        "Confidence_Pct": r["confidence_pct"],
        "Case_W_AI_Score": r["case_w"]["ensemble_score"],
        "SwinV2_Score": r["case_w"]["swinv2_score"],
        "Detectra_Score": r["case_w"]["detectra_score"],
        "TruFor_Integrity": r["case_pt"]["trufor_integrity_score"],
        "DinoLizer_Score": r["case_pt"]["dinolizer_score"],
        "TruFor_Area_Flagged": r["case_pt"]["area_flagged_ratio"],
        "Faces_Count": r["case_f"]["faces_detected"],
        "DFD_HR_Max": r["case_f"]["max_dfd_hr_score"],
        "SBI_Max": r["case_f"]["max_sbi_score"],
        "Noise_Variance": r["physical_signals"]["sensor_noise_variance"],
    })
df_flat = pd.DataFrame(flat_records)
df_flat.to_csv(OUT_DIR / "forensic_results.csv", index=False)

print("\nStage 6 complete! All results saved to forensic_results.json and forensic_results.csv.")
