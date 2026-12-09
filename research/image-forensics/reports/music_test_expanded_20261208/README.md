# Custom image experiment · 16 images

The cohort used the supplied labels for nine AI images and seven controls. The expanded sweep evaluated 144 views and 229,218 recipes. The original [report](report.html) records which models and views ran. [Aggregate replay results](../../custom16_aggregate.csv)

| Recipe | AI caught | Controls falsely flagged | Balanced accuracy |
| --- | --- | --- | --- |
| Smaug three-crop + trusted C2PA | 7/9 | 0/7 | 88.9% |
| Frozen Quick ensemble replay | 6/9 | 1/7 | 76.2% |
| Earlier W4 raw rule | 3/9 | 0/7 | 66.7% |

The replay applied the public-benchmark calibration and frozen Quick recipe to saved component scores. The 16 images were held out of that recipe’s fitting. The earlier sweep selected its top result on the same small folder and reached 92.9%. Repeating selection while holding out an image yielded 54.8%, and grouping related files brought it to 43.7%.

Read this as a transfer check on the recorded folder. The [full benchmark](../case_specific_image_forensics_20261208_234803/README.md) measures a broader mix of sources.
