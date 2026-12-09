from pathlib import Path

p = Path(r"D:\KalDrishti\model_testing_and_scoring\models_impl\mvss_net\mvssnet.py")
lines = p.read_text(encoding="utf-8").splitlines()

new_lines = []
skip = False
for line in lines:
    if "pretrain_dict = model_zoo.load_url" in line:
        new_lines.append("    if pretrained:")
        new_lines.append("        try:")
        new_lines.append("            pretrain_dict = model_zoo.load_url(model_urls[backbone])")
        new_lines.append("            model.load_state_dict(pretrain_dict, strict=False)")
        new_lines.append("        except Exception:")
        new_lines.append("            pass")
        skip = True
    elif skip and "return model" in line:
        skip = False
        new_lines.append(line)
    elif not skip:
        new_lines.append(line)

p.write_text("\n".join(new_lines), encoding="utf-8")
print("Patched mvssnet.py successfully!")
