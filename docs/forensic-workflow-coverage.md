# Forensic workflow coverage

This maps the original Full Forensic Pipeline design to the current desktop implementation. It also identifies features the app can demonstrate today.

| Flow stage | Desktop implementation | Coverage |
| --- | --- | --- |
| Intake and preservation | Explorer menu and desktop import. Copy originals, compute SHA-256, verify storage before each tool, and record case and asset IDs. | Live for still JPEG, PNG and WebP. |
| Decode, transforms and applicability | Bounded decode, EXIF orientation, preserved preview, per-model input views, explicit geometric limits and detection coverage. | Partial. A unified quality profile and replayable view catalog are pending. |
| Case planning and tool dispatch | Quick and Forensic plans record queued, completed, skipped, inconclusive and failed tasks per asset. Manifest-pinned tools run in an offline worker. Retries preserve earlier event history. | Live as an ordered still-image pipeline. Interactive claim-specific routing is pending. |
| Whole-image screening | Smaug and SwinV2 feed W4. Forensic runs also evaluate Detectra, Community Forensics and dima806 ViT for W1, plus a SwinV2 JPEG sensitivity check. The result can abstain when inputs disagree. | Live. This replaces the flowchart’s proposed Approach 5 and CLIP Quick profile. |
| Content credentials and provenance | Offline C2PA on preserved bytes. Trust policy, signer state, validation details and optional sidecars. | Live for supported local assets. Watermark checks and automatic signed lineage reconciliation are pending. |
| Local manipulation and generative edits | TruFor, MVSS-Net, DinoLizer, original-coordinate overlays, raw maps where supported, residual, frequency and JPEG diagnostics. | Live. Multi-scale tile fusion and cross-model regional adjudication are pending. |
| Face regions | A pinned YuNet checkpoint proposes face candidates. DFD-HR still-image mode and SBI score the same crop coordinates. Review the paired scores by region. | Live. Face proposals are bounded and can miss small and oblique faces. |
| Reference comparison | Select a case reference. SIFT registration and overlap-aware differences produce a separate measured exhibit. | Live with an examiner-supplied reference. OCR and automatic local corpus search are pending. |
| Online source and event verification | Optional Brave text and Google Cloud Vision image providers. Review the payload before submission, save candidate links and attach a case reference and comparison. | Partial. Automated archive research, source chronology and event truth evaluation are pending. |
| Evidence synthesis and human review | W4 and W1 for synthesis. Separate model, provenance and comparison results. Examiner notes, retries and run history. | Partial. There is no universal authenticity decision. Claim-level adjudication and targeted follow-up are pending. |
| Review report and export | Per-image exhibits, scope, named models, paired face scores, diagnostic maps, detailed check outcomes, analyst notes, audit history and a manifest. | Live. Manifest verifies bytes. Report signing and automated frozen replay are pending. |
| Multimedia and cross-evidence timeline | Still-image workspace. | Video, audio, image-to-video matching and other exhibits are pending. |

Sensitive-content handling, screenshot child-asset extraction and generalized claim correlation appear in the architectural design. Each requires its own implementation and evaluation before the workstation can report those capabilities.

## Evidence from the reference reports

The earlier three-photo review showed original previews, TruFor and DinoLizer overlays, a paired DFD-HR / SBI face view, whole-image scores and optional JPEG/texture/spectrum exhibits. This export keeps that per-image structure and adds model coverage, C2PA, authoritative distinctions between visual exhibits, links to individual check results and an event trail.

Phase B W4 and W1 formulas are ported from the benchmark code. The scores in the benchmark describe its sample and input protocol. The desktop preserves evidence, can transform views differently, and displays uncertainty separately. A fixture smoke test checks that the integration works. A held-out study would measure field accuracy.
