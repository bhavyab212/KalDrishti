# KalDrishti Case-Specific Forensics Dataset Cards

Total benchmark rows indexed: **9420** | Audit summary: `{"total_rows": 9420, "by_case": {"W": 2586, "F": 1315, "P": 1683, "B": 387, "T": 1748, "E": 100, "R": 160, "V": 173, "C": 1268}, "by_dataset": {"ai_detector_arena_v0_1": 2031, "whole_image_hard_negatives": 60, "tiny_genimage_curated": 450, "kaldrishti_custom_45": 45, "face_manipulation_crops": 1288, "face_fullscene_benchmark": 27, "sagid_partial_ai_edit": 1000, "magicbrush_curated": 563, "opensdi_test_curated": 120, "background_benchmark": 387, "imd2020_traditional": 1233, "casia_v2_curated": 395, "copymove_controlled_suite": 120, "outpainting_and_mixed": 100, "reference_comparison_benchmark": 160, "provenance_c2pa_suite": 173, "newsclippings_balanced": 1200, "context_ai_ocr_controls": 68}, "shared_sha256_clusters": 677, "external_arena_overlapping_shas": 2038}`

## Dataset & Gate Notes
- `stefpapad/VERITE` (`images.zip`): **Excluded (HTTP 401 gated HF repository)**. External Case C evaluation uses `context_ai_ocr_controls` plus stratified NewsCLIPpings unseen sources.
- `external_validation/github_ai_detect_arena_v0_1`: Audited against `whole_image_screening`; overlapping SHA-256 hashes detected and excluded from external scoring.

| Case | Dataset | Provenance Tier | Role | Count | Positives | Negatives |
|---|---|---|---|---:|---:|---:|
| B | background_benchmark | controlled_derived | primary | 50 | 30 | 20 |
| B | background_benchmark | public_curated | primary | 337 | 37 | 300 |
| C | context_ai_ocr_controls | controlled_derived | controlled_ai_and_ocr_captions | 68 | 34 | 34 |
| C | newsclippings_balanced | public_benchmark | primary | 1200 | 600 | 600 |
| E | outpainting_and_mixed | controlled_derived | primary | 100 | 70 | 30 |
| F | face_fullscene_benchmark | controlled_derived | full_scene_multi_face | 27 | 9 | 18 |
| F | face_manipulation_crops | public_benchmark | still_face_primary | 1288 | 788 | 500 |
| P | magicbrush_curated | public_curated | paired_instruction_edits | 563 | 263 | 300 |
| P | opensdi_test_curated | public_curated | external_clean_control | 60 | 0 | 60 |
| P | opensdi_test_curated | public_curated | external_generalization | 60 | 60 | 0 |
| P | sagid_partial_ai_edit | public_benchmark | primary | 1000 | 500 | 500 |
| R | reference_comparison_benchmark | controlled_derived | primary | 60 | 0 | 60 |
| R | reference_comparison_benchmark | public_curated | primary | 100 | 100 | 0 |
| T | casia_v2_curated | public_curated | external_clean_control | 135 | 0 | 135 |
| T | casia_v2_curated | public_curated | external_generalization | 260 | 260 | 0 |
| T | copymove_controlled_suite | controlled_derived | controlled_copymove_and_negatives | 120 | 120 | 0 |
| T | imd2020_traditional | public_benchmark | primary | 1233 | 819 | 414 |
| V | provenance_c2pa_suite | controlled_derived | primary | 22 | 0 | 22 |
| V | provenance_c2pa_suite | public_curated | primary | 30 | 0 | 30 |
| V | provenance_c2pa_suite | public_official_c2pa | primary | 121 | 15 | 106 |
| W | ai_detector_arena_v0_1 | public_benchmark | primary | 2031 | 1018 | 1013 |
| W | kaldrishti_custom_45 | internal_historical | historical_calibration_ref | 45 | 20 | 25 |
| W | tiny_genimage_curated | public_curated | external_generalization | 450 | 315 | 135 |
| W | whole_image_hard_negatives | controlled_derived | hard_negative_control | 60 | 0 | 60 |