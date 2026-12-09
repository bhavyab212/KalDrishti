import os
import sys
import time
import urllib.request
from pathlib import Path
import torch
import torch.nn as nn
import torch.nn.functional as F
import numpy as np
from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
MODELS_DIR = REPO_ROOT / ".local" / "models" / "partial_ai_edit" / "iid_net"
MODELS_DIR.mkdir(parents=True, exist_ok=True)
WEIGHTS_PATH = MODELS_DIR / "IID_weights.pth"

# Download weights if not present
if not WEIGHTS_PATH.exists() or WEIGHTS_PATH.stat().st_size < 1000:
    print(f"Downloading IID_weights.pth to {WEIGHTS_PATH}...")
    url = "https://raw.githubusercontent.com/HighwayWu/InpaintingForensics/master/weights/IID_weights.pth"
    urllib.request.urlretrieve(url, WEIGHTS_PATH)
    print("Download complete.")

# Define architecture
def constrained_weights(weights):
    weights = weights.permute(2, 3, 0, 1)
    weights = weights * 10000
    weights[2, 2, :, :] = 0
    filter_1 = weights[:, :, 0, 0].reshape(1, 1, 1, 25)
    filter_1 = filter_1 / filter_1.sum(3).reshape(1, 1, 1, 1)
    filter_1[0, 0, 0, 12] = -1
    filter_2 = weights[:, :, 0, 1].reshape(1, 1, 1, 25)
    filter_2 = filter_2 / filter_2.sum(3).reshape(1, 1, 1, 1)
    filter_2[0, 0, 0, 12] = -1
    filter_3 = weights[:, :, 0, 2].reshape(1, 1, 1, 25)
    filter_3 = filter_3 / filter_3.sum(3).reshape(1, 1, 1, 1)
    filter_3[0, 0, 0, 12] = -1
    weights[:, :, 0, 0] = filter_1.reshape(1, 1, 5, 5)
    weights[:, :, 0, 1] = filter_2.reshape(1, 1, 5, 5)
    weights[:, :, 0, 2] = filter_3.reshape(1, 1, 5, 5)
    return weights.permute(2, 3, 0, 1)

def fixed_padding(inputs, kernel_size, dilation):
    kernel_size_effective = kernel_size + (kernel_size - 1) * (dilation - 1)
    pad_total = kernel_size_effective - 1
    pad_beg = pad_total // 2
    pad_end = pad_total - pad_beg
    return F.pad(inputs, (pad_beg, pad_end, pad_beg, pad_end))

class CustomizedConv(nn.Module):
    def __init__(self, channels=1, choice='similarity'):
        super().__init__()
        self.channels = channels
        self.choice = choice
        kernel = [[0.03598, 0.03735, 0.03997, 0.03713, 0.03579],
                  [0.03682, 0.03954, 0.04446, 0.03933, 0.03673],
                  [0.03864, 0.04242, 0.07146, 0.04239, 0.03859],
                  [0.03679, 0.03936, 0.04443, 0.03950, 0.03679],
                  [0.03590, 0.03720, 0.04003, 0.03738, 0.03601]]
        kernel = torch.FloatTensor(kernel).unsqueeze(0).unsqueeze(0)
        kernel = np.repeat(kernel, self.channels, axis=0)
        self.weight = nn.Parameter(data=kernel, requires_grad=False)
        self.kernel = nn.modules.utils._pair(3)
        self.stride = nn.modules.utils._pair(1)

    def forward(self, x):
        if self.choice == 'median':
            x = F.pad(x, (1, 1, 1, 1), mode='reflect')
            x = x.unfold(2, self.kernel[0], self.stride[0]).unfold(3, self.kernel[1], self.stride[1])
            return x.contiguous().view(x.size()[:4] + (-1,)).median(dim=-1)[0]
        else:
            return F.conv2d(x, self.weight.to(x.device), padding=2, groups=self.channels)

class SepConv(nn.Module):
    def __init__(self, C_in, C_out, kernel_size, stride, padding):
        super().__init__()
        self.op = nn.Sequential(
            nn.ReLU(inplace=False),
            nn.Conv2d(C_in, C_in, kernel_size=kernel_size, stride=stride, padding=padding, groups=C_in, bias=False),
            nn.Conv2d(C_in, C_in, kernel_size=1, padding=0, bias=False),
            nn.BatchNorm2d(C_out, affine=False),
        )
    def forward(self, x):
        return self.op(x)

class Identity(nn.Module):
    def forward(self, x):
        return x

class SeparableConv2d(nn.Module):
    def __init__(self, inplanes, planes, kernel_size=3, stride=1, dilation=1, bias=False, BatchNorm=nn.BatchNorm2d):
        super().__init__()
        self.conv1 = nn.Conv2d(inplanes, inplanes, kernel_size, stride, 0, dilation, groups=inplanes, bias=bias)
        self.bn = BatchNorm(inplanes)
        self.pointwise = nn.Conv2d(inplanes, planes, 1, 1, 0, 1, 1, bias=bias)
    def forward(self, x):
        x = fixed_padding(x, self.conv1.kernel_size[0], dilation=self.conv1.dilation[0])
        return self.pointwise(self.bn(self.conv1(x)))

operation_canditates = {
    '00': lambda filter1, filter2, stride, dilation: SeparableConv2d(filter1, filter2, 3, stride, dilation),
    '01': lambda filter1, filter2, stride, dilation: SepConv(filter1, filter2, 3, stride, 1),
    '02': lambda filter1, filter2, stride, dilation: SepConv(filter1, filter2, 5, stride, 2),
    '03': lambda filter1, filter2, stride, dilation: Identity(),
}

class Block(nn.Module):
    def __init__(self, inplanes, planes, reps, stride=1, dilation=1, BatchNorm=None, start_with_relu=True, grow_first=True, genotype=None):
        super().__init__()
        if not genotype:
            genotype = ['03', '03', '03']
        if planes != inplanes or stride != 1:
            self.skip = nn.Conv2d(inplanes, planes, 1, stride=stride, bias=False)
            self.skipbn = BatchNorm(planes)
        else:
            self.skip = None
        self.relu = nn.ReLU()
        rep = []
        filters = inplanes
        if grow_first:
            rep.append(self.relu)
            rep.append(SeparableConv2d(inplanes, planes, 3, 1, dilation, BatchNorm=BatchNorm))
            rep.append(BatchNorm(planes))
            filters = planes
        for i in range(reps - 1):
            rep.append(self.relu)
            rep.append(operation_canditates[genotype[i]](filters, filters, 1, dilation))
            rep.append(BatchNorm(filters))
        if not grow_first:
            rep.append(self.relu)
            rep.append(SeparableConv2d(inplanes, planes, 3, 1, dilation, BatchNorm=BatchNorm))
            rep.append(BatchNorm(planes))
        rep.append(self.relu)
        rep.append(operation_canditates[genotype[2]](filters, filters, stride, 1))
        rep.append(BatchNorm(planes))
        if not start_with_relu:
            rep = rep[1:]
        self.rep = nn.Sequential(*rep)

    def forward(self, inp):
        x = self.rep(inp)
        skip = self.skipbn(self.skip(inp)) if self.skip is not None else inp
        return x + skip

class Global_Local_Attention(nn.Module):
    def __init__(self):
        super().__init__()
        self.local_att = CustomizedConv(256, choice='similarity')

    def forward(self, x):
        tmp = x
        B, C, H, W = tmp.shape
        former = tmp.permute(0, 2, 3, 1).view(B, H * W, -1)
        num_0 = torch.einsum('bik,bjk->bij', [former, former])
        norm_former = torch.einsum("bij,bij->bi", [former, former])
        den_0 = torch.sqrt(torch.einsum('bi,bj->bij', [norm_former, norm_former])) + 1e-8
        cosine = num_0 / den_0

        F_local = self.local_att(x.clone())

        top_T = 15
        cosine_max, indexes = torch.topk(cosine, top_T, dim=2)
        dy_T = top_T
        for t in range(top_T):
            if torch.mean(cosine_max[:, :, t]) >= 0.5:
                dy_T = t
        dy_T = max(2, dy_T)

        mask = torch.ones(B, H * W, device=x.device)
        mask_index = (mask == 1).nonzero()[:, 1].view(B, -1)
        idx_b = torch.arange(B, device=x.device).long().unsqueeze(1).expand(B, mask_index.size(1))

        rtn = tmp.clone().permute(0, 2, 3, 1).view(B, H * W, -1)
        for t in range(1, dy_T):
            mask_index_top = (mask == 1).nonzero()[:, 1].view(B, -1).gather(1, indexes[:, :, t])
            ind_1st_top = torch.zeros(B, H * W, H * W, device=x.device)
            ind_1st_top[(idx_b, mask_index, mask_index_top)] = 1
            rtn += torch.bmm(ind_1st_top, former)
        rtn = rtn / dy_T
        F_global = rtn.permute(0, 2, 1).view(tmp.shape)
        return torch.cat([x, F_global, F_local], dim=1)

def get_pf_list():
    pf1 = np.array([[0, 0, 0], [0, -1, 0], [0, 1, 0]], dtype=np.float32)
    pf2 = np.array([[0, 0, 0], [0, -1, 1], [0, 0, 0]], dtype=np.float32)
    pf3 = np.array([[0, 0, 0], [0, -1, 0], [0, 0, 1]], dtype=np.float32)
    return [torch.tensor(p) for p in [pf1, pf2, pf3, pf1, pf2, pf3, pf1, pf2, pf3]]

class IID_Net(nn.Module):
    def __init__(self):
        super().__init__()
        BatchNorm = nn.BatchNorm2d
        self.normal_conv = nn.Conv2d(3, 3, kernel_size=5, stride=1, padding=2, bias=False)
        self.pf_conv = nn.Conv2d(3, 9, kernel_size=3, stride=1, padding=1, bias=False)
        self.bayar_conv = nn.Conv2d(3, 3, kernel_size=5, stride=1, padding=2, bias=False)
        self.conv1 = nn.Conv2d(15, 32, 3, stride=2, padding=1, bias=False)
        self.bn1 = BatchNorm(32)
        self.relu = nn.ReLU(True)
        self.conv2 = nn.Conv2d(32, 64, 3, stride=1, padding=1, bias=False)
        self.bn2 = BatchNorm(64)

        self.cell1 = Block(64, 128, reps=3, stride=2, BatchNorm=BatchNorm, start_with_relu=False, genotype=['01', '03', '00'])
        self.cell2 = Block(128, 256, reps=3, stride=2, BatchNorm=BatchNorm, start_with_relu=True, grow_first=True, genotype=['02', '00', '00'])
        self.cell3 = Block(256, 256, reps=3, stride=1, BatchNorm=BatchNorm, start_with_relu=True, grow_first=True, genotype=['03', '02', '00'])
        self.cell4 = Block(256, 256, reps=3, stride=1, dilation=2, BatchNorm=BatchNorm, start_with_relu=True, grow_first=True, genotype=['01', '00', '01'])
        self.cell5 = Block(256, 256, reps=3, stride=1, dilation=2, BatchNorm=BatchNorm, start_with_relu=True, grow_first=True, genotype=['00', '02', '00'])
        self.cell6 = Block(256, 256, reps=3, stride=1, dilation=2, BatchNorm=BatchNorm, start_with_relu=True, grow_first=True, genotype=['00', '01', '00'])
        self.cell7 = Block(256, 256, reps=3, stride=1, dilation=2, BatchNorm=BatchNorm, start_with_relu=True, grow_first=True, genotype=['02', '03', '02'])
        self.cell8 = Block(256, 256, reps=3, stride=1, dilation=2, BatchNorm=BatchNorm, start_with_relu=True, grow_first=True, genotype=['03', '03', '00'])
        self.cell9 = Block(256, 256, reps=3, stride=1, dilation=2, BatchNorm=BatchNorm, start_with_relu=True, grow_first=True, genotype=['02', '02', '00'])
        self.cell10 = Block(256, 256, reps=3, stride=1, dilation=2, BatchNorm=BatchNorm, start_with_relu=True, grow_first=True, genotype=['00', '01', '03'])

        self.att = Global_Local_Attention()
        self.decision = nn.Sequential(
            nn.UpsamplingBilinear2d(scale_factor=2),
            nn.Conv2d(256 * 3, 256, 3, stride=1, padding=1),
            nn.BatchNorm2d(256),
            nn.ReLU(inplace=True),
            nn.Conv2d(256, 256, 3, stride=1, padding=1),
            nn.BatchNorm2d(256),
            nn.ReLU(inplace=True),
            nn.UpsamplingBilinear2d(scale_factor=2),
            nn.Conv2d(256, 256, 3, stride=1, padding=1),
            nn.BatchNorm2d(256),
            nn.ReLU(inplace=True),
            nn.Conv2d(256, 256, kernel_size=3, stride=1, padding=1),
            nn.BatchNorm2d(256),
            nn.ReLU(inplace=True),
            nn.UpsamplingBilinear2d(scale_factor=2),
            nn.Conv2d(256, 1, 3, stride=1, padding=1),
        )

        self.pf_list = get_pf_list()
        self.reset_pf()
        self.median = CustomizedConv(choice='median')

    def forward(self, x):
        _, _, H, W = x.shape
        self.bayar_conv.weight.data = constrained_weights(self.bayar_conv.weight.data)
        bayar_x = self.bayar_conv(x)
        normal_x = self.normal_conv(x)
        pf_x = self.pf_conv(x)
        x = torch.cat([normal_x, bayar_x, pf_x], dim=1)
        x = self.relu(self.bn1(self.conv1(x)))
        x = self.relu(self.bn2(self.conv2(x)))

        x = self.cell1(x)
        x = self.cell2(x)
        x = self.cell3(x)
        x = self.cell4(x)
        x = self.cell5(x)
        x = self.cell6(x)
        x = self.cell7(x)
        x = self.cell8(x)
        x = self.cell9(x)
        x = self.cell10(x)

        x = self.att(x)
        x = self.decision(x)
        x = self.median(x)
        x = F.interpolate(x, (H, W))
        return torch.sigmoid(x)

    def reset_pf(self):
        for idx, pf in enumerate(self.pf_list):
            self.pf_conv.weight.data[idx, :, :, :] = pf

device = "cuda:0" if torch.cuda.is_available() else "cpu"
print(f"Testing IID-Net on {device}...")

model = IID_Net().to(device)
ckpt = torch.load(WEIGHTS_PATH, map_location=device, weights_only=False)
cleaned_ckpt = {k[len("module."):] if k.startswith("module.") else k: v for k, v in ckpt.items()}
model.load_state_dict(cleaned_ckpt, strict=True)
model.eval()
print(f"Loaded {sum(p.numel() for p in model.parameters())/1e6:.2f}M params successfully!")

# Test inference on a sample image
sample_img_path = list((REPO_ROOT / "datasets" / "partial_ai_edit" / "images").glob("*.jpg"))[0]
with Image.open(sample_img_path) as im:
    rgb = im.convert("RGB")
    arr = np.array(rgb).astype(np.float32) / 255.0
    arr = (arr - 0.5) / 0.5 # Normalization used in IID-Net
    tensor = torch.from_numpy(arr).permute(2, 0, 1).unsqueeze(0).float().to(device)

torch.cuda.reset_peak_memory_stats()
start = time.perf_counter()
with torch.no_grad():
    out = model(tensor)
elapsed = time.perf_counter() - start

peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024)
loc_map = out[0, 0].cpu().numpy()
print(f"Inference elapsed: {elapsed*1000:.2f} ms")
print(f"Localization map shape: {loc_map.shape}, range: [{loc_map.min():.4f}, {loc_map.max():.4f}]")
print(f"Mean score: {loc_map.mean():.4f}, 95th percentile: {np.percentile(loc_map, 95):.4f}")
print(f"Peak VRAM: {peak_vram:.2f} MiB")
