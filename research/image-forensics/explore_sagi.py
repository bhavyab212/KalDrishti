import urllib.request

url = "https://raw.githubusercontent.com/mever-team/diffusionprint/main/TruFor/models/DnCNN.py"
req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
content = urllib.request.urlopen(req).read().decode("utf-8")
print(content[1500:])
