# Wartburg exhibit photo comparison

This example uses two published JPEGs of the same museum photograph. It shows a documented object removal against a known reference.

| Repository file | Source and attribution | SHA-256 |
| --- | --- | --- |
| [wartburg-reference.jpg](./wartburg-reference.jpg) | [Wartburg-313-1-Sport-Coupe.jpg](https://commons.wikimedia.org/wiki/File:Wartburg-313-1-Sport-Coupe.jpg) by Klaus Nahr | `6bcddc90646b87928c932fee985bc462595b315f60c30fd7d15ecc93ea35306f` |
| [wartburg-questioned.jpg](./wartburg-questioned.jpg) | [Wartburg-313-1-Sport-Coupe (retouched).jpg](https://commons.wikimedia.org/wiki/File:Wartburg-313-1-Sport-Coupe_(retouched).jpg), photograph by Klaus Nahr and retouch by NearEMPTiness | `0bafe3e94521daf98e4a6867604360145efd6d0f605ecd20627e9a530bfc58b6` |

Both source photographs are licensed under [CC BY-SA 2.0 Generic](https://creativecommons.org/licenses/by-sa/2.0/) and are included as downloaded from Wikimedia Commons, with renamed filenames. NearEMPTiness documented removing the explanatory display placard in front of the front wheel. This archive also includes [the derived KalDrishti difference overlay](./wartburg-difference-overlay.jpg) under CC BY-SA 2.0 Generic, with the same photo and retouch attribution. The overlay applies KalDrishti's measured difference field to the questioned photo.

## Verified output

The image comparison worker completed on these files. It found **1,850 inliers out of 1,854 candidate feature matches** and **100% overlap** on its **1,600 × 927** analysis grid. The largest measured change corresponds to the placard. Small JPEG and registration differences can appear elsewhere.

[Open the walkthrough](../../README.md#try-the-sample-case)
