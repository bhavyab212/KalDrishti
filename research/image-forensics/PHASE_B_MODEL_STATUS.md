# Phase B preparation status

The Phase A catalog and technique inventory are in reports/all_image_cases/run_20261124_phase_a/. They are historical records. Recheck model availability against actual files and current logs before using their status fields.

The Phase A catalog has 51 entries, including 10 deferred out-of-context entries. The Phase A technique ledger lists 7 executed/scored and 21 other rows including diagnostics, unsupported methods and missing checkpoints. A task-specific positive label or mask is unavailable for many custom images. The reproduce.ps1 -Phase B -Approved branch only prints a message and does not execute a Phase B benchmark.

prepare_phase_b_models.py requests pinned Hugging Face artifacts for RelayFormer, DFD-HR, GAPL, FSFM, TwinD and MaskCLIP. Its manifest is written under .local/models/phase_b_preparation/download_manifest.json as each model finishes. A completed download is not yet an inference-ready adapter. MaskCLIP has several published checkpoints and the script selects one SD1.5 checkpoint; validate its role against the author's configuration.

Other requested artifacts include DinoLizer from the author's Nextcloud, AdaIFL and SPAI from their author-linked Google Drive files, PRL's detector head plus a separate DINOv3 backbone, and additional code or weights for B-Free, Mesorch, DINOv3-IML, RITA, Co-Transformers, SAFIRE, Effort, M2F2-Det and others in the master catalog. Some public checkpoints or access permissions may be unavailable. Consult catalog_coverage.csv for the initial entries and verify directly. The PRL head alone cannot perform inference.

Git source checkouts in .local/model_sources/phase_b_B-Free and .local/model_sources/phase_b_TwinD are source code only. Their presence does not prove the model weights and dependencies work. The dedicated .local/phase_b_tools folder contains the gdown download utility and dependencies.

The owner expects a complete, updated per-checkpoint ledger, actual model loading checks, and the full Phase B harness. These remain pending until documented by a later completed run.

At the last check RelayFormer, DFD-HR and DinoLizer checkpoint files and the PRL head had downloaded. Their adapters and inference are not verified. TwinD returned HTTP 401 for its gated model weights and requires an authorized Hugging Face account. Additional large transfers were still in progress. PHASE_B_MODEL_INVENTORY.csv records the latest confirmed state at creation time, and the download manifest may contain newer outcomes.
