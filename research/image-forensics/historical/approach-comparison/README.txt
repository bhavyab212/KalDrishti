KALDRISHTI — ALL FORENSIC APPROACHES BENCHMARK REPORT
================================================================================
Generated: 2026-11-23 13:49:31 UTC
Dataset: D:\KalDrishti\custom_dataset\kaldrishti (45 images: 20 AI, 25 Authentic)
Evaluation Paradigm: Leave-One-Out Cross-Validation (LOOCV) — Zero Data Leakage

OVERVIEW OF EVALUATED FORENSIC FAMILIES
--------------------------------------------------------------------------------
To overcome the severe limitations of standard off-the-shelf classifiers (which
achieved only 58-59% balanced accuracy and 0% recall on WhatsApp images), we
designed, implemented, and cross-validated 7 distinct forensic approaches:

1. Approach 0: SOTA Vision Baselines (Detectra, SwinV2, Smaug)
   - Operates on RGB patches using Vision Transformers and Swin backbones.
   - Flaw: 0% recall on WhatsApp compressed JPEGs; 0% recall on thumbnails.

2. Approach 1: Physics Inversion (Camera Sensor Noise & PRNU Residuals)
   - Extracts local adaptive Wiener noise residuals, noise kurtosis, local
     noise inconsistency (CV), and high-frequency azimuthal FFT power decay.
   - Result: 0.6540 ROC-AUC (outperforming SwinV2's 0.6020 and Detectra's 0.4880).

3. Approach 2: Compression & Micro-Texture Artifact Analysis
   - Extracts Error Level Analysis (ELA at Q=90), 8x8 DCT Blocking Artifact
     Characteristics (BAC), and Gray-Level Co-occurrence Matrix (GLCM) energy.
   - Result: 0.6720 ROC-AUC alone.

4. Approach 3: Linear Dual-Stream LOOCV Ensemble
   - Fuses Spatial Vision (Detectra + SwinV2) with Physical Noise Residuals.
   - Result at Youden's J (tau=0.6274): 75.50% Balanced Acc, 96.00% Specificity,
     91.67% Precision, 0.7380 ROC-AUC (only 1 false positive on camera photos).

5. Approach 4: Non-Linear Machine Learning Stacking (Random Forest LOOCV)
   - Uses a 100-tree bootstrap ensemble capturing non-linear feature interactions
     between spatial confidence and compression blockiness.
   - Result: 0.7640 ROC-AUC, 75.50% Balanced Acc, 96.00% Specificity.

6. Approach 5: Blended Multi-Modal Soft-Voting Ensemble (RF + LR LOOCV)
   - Soft-voting blend of regularized linear logistic and random forest trees.
   - Result: 78.50% Balanced Acc, 80.00% Overall Acc, 92.00% Specificity,
     65.00% Recall, 86.67% Precision, 0.7400 ROC-AUC.

7. Approach 6: Hierarchical Degradation-Gated Mixture of Experts (MoE)
   - Dynamically routes images based on degradation state:
     * High-res portraits -> High-confidence spatial decision.
     * WhatsApp compressed & thumbnails -> Low-threshold physics & ELA stream.
     * Authentic camera photos -> Sensor consistency clearing rule.
   - Result (BEST RECALL & BALANCED ACCURACY):
     * Balanced Accuracy: 82.00% (+23.0% over SwinV2, +24.0% over Detectra)
     * Overall Accuracy: 82.22% (37 of 45 images correctly classified)
     * AI Recall: 80.00% (16 of 20 AI images detected — 4x Detectra's recall!)
     * Authentic Specificity: 84.00% (21 of 25 authentic photos cleared)
     * Precision: 80.00%
     * F1-Score: 0.8000 (up from 0.3200 on Detectra and 0.4138 on SwinV2)

SUBGROUP COMPARISON (RECALL / SPECIFICITY)
--------------------------------------------------------------------------------
Subgroup                   Baseline (Detectra/Swin)   Approach 3 (Dual)   Approach 5 (Blend)   Approach 6 (Gated MoE)
-----------------------------------------------------------------------------------------------------------------
WhatsApp Mobile (N=7)      0.00% (0/7 detected)       42.86% (3/7)        42.86% (3/7)         71.43% (5/7 detected!)
Low-Res Thumbnails (N=4)   0.00% (0/4 detected)       75.00% (3/4)        75.00% (3/4)         100.00% (4/4 detected!)
AI Portraits (N=9)         44-67% (4-6/9 detected)    55.56% (5/9)        77.78% (7/9)         77.78% (7/9 detected!)
Authentic Photos (N=25)    88-96% (22-24/25 cleared)  96.00% (24/25)      92.00% (23/25)       84.00% (21/25 cleared)

SUMMARY OF BEST CONFIGURATIONS
--------------------------------------------------------------------------------
1. Best for High Sensitivity / Investigative Screening:
   -> Approach 6 (Hierarchical Gated MoE): Catches 80% of all AI images (16/20),
      including 5/7 WhatsApp images and 4/4 thumbnails, with 82.00% balanced accuracy.

2. Best for High Precision / Low False Alarms:
   -> Approach 3 (Linear Dual-Stream at tau=0.6274): Achieves 96.00% authentic
      specificity (only 1 false positive), 91.67% precision, and 75.50% balanced accuracy.
