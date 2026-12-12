# KalDrishti Image Analysis

Run the matching KalDrishti Windows installer. In Chrome or Edge, open the Extensions page, enable Developer mode, choose **Load unpacked**, and select the **browser-extension** directory inside the KalDrishti install folder. Pin the extension to see the green outline while the app is connected.

Right-click an image and choose **KalDrishti → Quick Analysis** or **Forensic Analysis**. Forensic lets you add media, assign one reference, and choose a focus before running. **Continue in app** opens the evidence and draft settings in the desktop case. The sidebar hands submitted runs off to a compact page card after five seconds on supported pages. Choose **Keep open** to stay in the sidebar. A submitted run previews in the sidebar before moving to a compact progress card on supported pages. Choose **Keep open** to stay in the sidebar. Open **History** in the sidebar to revisit browser analyses.

If the browser cannot fetch a selected file, KalDrishti uses the visible image. When it cannot reliably select the image bounds, mark the region in the sidebar and confirm it. **Capture visible image** also works when a site prevents the image context menu. Browser crops provide advisory results from displayed pixels. Analysis runs locally with the models installed in KalDrishti. Add a page link from the Forensic sidebar when it should be preserved with the evidence.

Run `npm run build:browser-images` for the unpacked extension. Run `npm run package:win` to build the Windows installer and register its matching native host. The installer includes the extension files. The browser handles loading them.
