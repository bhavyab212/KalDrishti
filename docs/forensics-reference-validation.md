# Reference comparison evidence

The examiner starts with the original display image. A registered comparison adds the aligned pair, overlap, measured regions and processing controls. The selected finding carries the same measurements into the case report and exports. A full package carries the image exhibits and their hashes. A summary retains the finding and omits the exhibit.

The worker compares the questioned image with the selected reference after alignment and global color correction. It evaluates a half-size resize and JPEG encodes at qualities 70 and 90. A region remains unresolved when a tested transformation accounts for its residual or a control could not run. Persistent differences are recorded as measurements with an undetermined cause. The regional floor is a diagnostic rule. The benchmark tests its behavior on edited and unedited pairs.

| Cohort | New worker | Pratyaksh challenger |
|---|---|---|
| Archived background, 132 pairs | 22 of 23 changes surfaced and 7 of 109 controls marked. 131 usable pairs. | 22 changes surfaced and 3 controls marked. 131 usable pairs. |
| Archived general reference, 70 pairs | 37 of 48 changes surfaced and 10 of 22 controls marked. 54 usable pairs. | 33 changes surfaced and 3 controls marked. 55 usable pairs. |
| Fresh controlled textures, 60 pairs | 10 of 10 localized changes and zero marks on 50 processing controls. | Archived comparisons only. |
| Fresh photo controls, 15 pairs | 5 of 5 controlled background replacements surfaced. Five JPEG reposts produced no persistent differences. Five unrelated pairs were inconclusive at alignment. | Archived comparisons only. |

The archived comparison uses the original split and the frozen challenger calibration. The fresh photo controls use five scikit-image photographs, planted background replacements, JPEG re-encodes and unrelated pairs. The mean bounding-box IoU on the five planted replacements was 0.444. These are controlled samples. Confirm challenger performance on independently collected background pairs before promoting it.

The reproducible archive and texture check is in [check-reference-evidence.py](/D:/KalDrishti-Rebuild/scripts/check-reference-evidence.py). Run it with the competitor harness Python environment and pass the competitor directory, frozen calibration JSON and an output JSON path. The [archive and texture results](/D:/KalDrishti/model_testing_and_scoring/reports/pratyaksh_vs_kaldrishti_20261209_233321/reference-evidence-recheck.json) and [photo control results](/D:/KalDrishti/model_testing_and_scoring/reports/pratyaksh_vs_kaldrishti_20261209_233321/reference-evidence-photo-controls.json) include per-pair outcomes and timings.
