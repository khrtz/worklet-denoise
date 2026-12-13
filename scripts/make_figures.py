"""Builds docs/images/*.png. Run `node scripts/render_demo.mjs` first (or `npm run figures`).\nAll signals are synthetic: a harmonic voice-like tone with 0.5 s bursts, white or pink noise, 50 Hz hum."""
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.colors import LinearSegmentedColormap
from matplotlib.patches import FancyArrowPatch, Rectangle

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "images"
DATA = ROOT / "scripts" / ".out"
OUT.mkdir(parents=True, exist_ok=True)

ACCENT = "#1B5FE0"
INK = "#1F2328"
GRAY = "#6B7280"
LIGHT = "#E5E7EB"
SR = 48000
plt.rcParams.update({
    "font.family": "DejaVu Sans",
    "font.size": 14,
    "axes.edgecolor": GRAY,
    "axes.labelcolor": INK,
    "xtick.color": INK,
    "ytick.color": INK,
    "figure.facecolor": "white",
    "savefig.dpi": 130,
    "axes.facecolor": "white",
})
CMAP = LinearSegmentedColormap.from_list("wb", ["#FFFFFF", "#CFE0FA", ACCENT, "#0A2A6B"])


def spectrogram(x, n=1024, hop=256):
    w = np.hanning(n)
    frames = np.lib.stride_tricks.sliding_window_view(x, n)[::hop]
    spec = np.abs(np.fft.rfft(frames * w, axis=1)) ** 2
    return 10 * np.log10(spec + 1e-12).T


def load(name):
    return np.fromfile(DATA / f"demo_{name}.f32", dtype="<f4").astype(np.float64)


def fig_hero():
    noisy, den = load("noisy"), load("denoised")
    a, b = spectrogram(noisy), spectrogram(den)
    ref = a.max()
    vmin, vmax = ref - 80, ref
    fmax = 6000
    kmax = int(fmax / (SR / 1024))
    dur = len(noisy) / SR
    fig, axes = plt.subplots(1, 2, figsize=(12, 4.6), sharey=True, dpi=100)
    for ax, s, title in zip(axes, (a, b), ("Input: voice + white noise + 50 Hz hum", "Output: worklet-denoise, strength 60")):
        im = ax.imshow(s[:kmax], origin="lower", aspect="auto", cmap=CMAP, vmin=vmin, vmax=vmax,
                       extent=[0, dur, 0, fmax / 1000])
        ax.set_title(title, loc="left", fontsize=14, color=INK, fontweight="bold")
        ax.set_xlabel("Time (s)")
    axes[0].set_ylabel("Frequency (kHz)")
    cb = fig.colorbar(im, ax=axes, fraction=0.025, pad=0.02)
    cb.set_label("Power (dB)")
    cb.outline.set_edgecolor(GRAY)
    fig.text(0.01, -0.04, "Synthetic signal, input SNR 8 dB, 48 kHz. Same color scale on both panels.", color=GRAY, fontsize=11)
    fig.savefig(OUT / "hero_spectrogram.png", bbox_inches="tight", pad_inches=0.15)
    plt.close(fig)


def box(ax, x, y, w, h, text, accent=False, size=12):
    ax.add_patch(Rectangle((x, y), w, h, fc=ACCENT if accent else "white", ec=ACCENT if accent else GRAY, lw=1.6, zorder=2))
    ax.text(x + w / 2, y + h / 2, text, ha="center", va="center", fontsize=size, color="white" if accent else INK,
            fontweight="bold" if accent else "normal", linespacing=1.3, zorder=3)


def arrow(ax, p, q, color=GRAY, lw=1.6, style="-|>"):
    ax.add_patch(FancyArrowPatch(p, q, arrowstyle=style, mutation_scale=14, color=color, lw=lw, shrinkA=0, shrinkB=0, zorder=1))


def fig_chain():
    fig, ax = plt.subplots(figsize=(12, 4.6), dpi=100)
    ax.set_xlim(0, 152)
    ax.set_ylim(0, 50)
    ax.axis("off")
    y, h = 22, 14
    items = [
        ("Rumble\nhighpass\n80 Hz", 15, False),
        ("Hum notches\n50 or 60 Hz\nx4 harmonics", 18, False),
        ("Spectral denoise\n(AudioWorklet)\nSTFT 1024, hop 256", 32, True),
        ("Presence\n+4 dB\n2.8 kHz", 15, False),
        ("Compressor\n4:1, -30 dB\n+6 dB makeup", 20, False),
        ("Wet\ngain", 10, False),
    ]
    x = 5
    prev = None
    centers = []
    for text, w, acc in items:
        bh = h + 4 if acc else h
        by = y - 2 if acc else y
        box(ax, x, by, w, bh, text, accent=acc)
        if prev is not None:
            arrow(ax, (prev, y + h / 2), (x, y + h / 2))
        prev = x + w
        x += w + 4
    out_x = x
    box(ax, out_x, y, 10, h, "out")
    arrow(ax, (prev, y + h / 2), (out_x, y + h / 2))
    arrow(ax, (0.5, y + h / 2), (5, y + h / 2))
    ax.text(0.5, y + h / 2 + 2, "in", fontsize=12, color=INK)
    # dry path
    ax.plot([2.5, 2.5, 45], [y + h / 2, 8, 8], color=GRAY, lw=1.6, zorder=1)
    box(ax, 45, 4, 52, 8, "Delay = wet latency (27 ms)\nDry path for A/B", size=12)
    ax.plot([97, out_x + 5, out_x + 5], [8, 8, y], color=GRAY, lw=1.6, zorder=1)
    arrow(ax, (out_x + 5, y - 3), (out_x + 5, y))
    ax.text(1, 49, "Processing chain: createDenoiseChain()", fontsize=15, fontweight="bold", color=INK, va="top")
    ax.text(1, 44, "Every stage except the denoiser is a standard Web Audio node.", fontsize=12, color=GRAY, va="top")
    fig.savefig(OUT / "chain.png", bbox_inches="tight", pad_inches=0.15)
    plt.close(fig)


def fig_stereo():
    fig, ax = plt.subplots(figsize=(12, 5.4), dpi=100)
    ax.set_xlim(0, 120)
    ax.set_ylim(0, 54)
    ax.axis("off")
    ax.text(1, 52, "Stereo in one FFT", fontsize=15, fontweight="bold", color=INK, va="top")
    # inputs
    box(ax, 1, 33, 12, 7, "L (frame)")
    box(ax, 1, 20, 12, 7, "R (frame)")
    box(ax, 22, 24, 22, 12, "z = L + jR\nre = L, im = R", size=12)
    box(ax, 50, 24, 24, 12, "1 complex FFT\n(N = 1024)", accent=True, size=12)
    for yy in (36.5, 23.5):
        arrow(ax, (13, yy), (22, 30))
    arrow(ax, (44, 30), (50, 30))
    # spectrum branch
    box(ax, 80, 36, 38, 10, "Per-bin power, both channels\nP[k] = (|Z[k]|^2 + |Z[N-k]|^2) / 2", size=11)
    box(ax, 80, 22, 38, 10, "Floor tracker + Wiener gain\ng[k] real, 0 < g <= 1", size=11)
    box(ax, 80, 8, 38, 10, "Z[k] * g[k]  and  Z[N-k] * g[k]\none gain for L and R", size=11)
    arrow(ax, (74, 30), (80, 41))
    arrow(ax, (99, 36), (99, 32))
    arrow(ax, (99, 22), (99, 18))
    # back
    box(ax, 50, 8, 24, 10, "1 inverse FFT", accent=True, size=12)
    arrow(ax, (80, 13), (74, 13))
    box(ax, 22, 8, 22, 10, "L' = re,  R' = im\noverlap-add", size=12)
    arrow(ax, (50, 13), (44, 13))
    box(ax, 1, 8, 12, 10, "L', R'")
    arrow(ax, (22, 13), (13, 13))
    ax.text(1, 2.5, "Why it keeps the image: a real, symmetric gain multiplies L[k] and R[k] by the same number, so the left/right ratio of every bin is unchanged.\n"
            "Cost: one forward and one inverse FFT per hop instead of two of each.", fontsize=11, color=GRAY, va="center")
    fig.savefig(OUT / "stereo_packing.png", bbox_inches="tight", pad_inches=0.15)
    plt.close(fig)


def fig_snr():
    rows = json.loads((DATA / "results.json").read_text())["rows"]
    fig, axes = plt.subplots(1, 2, figsize=(12, 4.6), sharey=True, dpi=100)
    shades = {30: "#9DBCF2", 60: ACCENT, 90: "#0A2A6B"}
    snrs = [5, 10, 20]
    for ax, noise in zip(axes, ("white", "pink")):
        ax.plot([0, 26], [0, 26], color=GRAY, lw=1, ls="--")
        ax.text(21.5, 22.8, "no change", color=GRAY, fontsize=11, rotation=36)
        for st in (30, 60, 90):
            sel = [r for r in rows if r["noise"] == noise and r["strength"] == st]
            sel.sort(key=lambda r: r["inputSnrDb"])
            ax.plot([r["snrIn"] for r in sel], [r["snrOut"] for r in sel], "o-", color=shades[st], lw=2.2, ms=7, label=f"strength {st}")
        ax.set_title(f"{noise.capitalize()} noise", loc="left", fontweight="bold", fontsize=14)
        ax.set_xlabel("SNR before (dB)")
        ax.set_xlim(0, 26)
        ax.set_ylim(0, 26)
        ax.grid(color=LIGHT, lw=0.8)
        for s in ("top", "right"):
            ax.spines[s].set_visible(False)
    axes[0].set_ylabel("SNR after (dB)")
    axes[0].legend(frameon=False, loc="upper left", fontsize=12)
    fig.text(0.01, -0.08, "Measured on synthetic signals: harmonic voice-like bursts + noise, 10 s, 48 kHz, first 2 s excluded.\nPoints: noise set to 5, 10, 20 dB below the voiced part; x is the SNR over the whole signal including pauses.",
             color=GRAY, fontsize=11)
    fig.savefig(OUT / "snr_improvement.png", bbox_inches="tight", pad_inches=0.15)
    plt.close(fig)


if __name__ == "__main__":
    fig_hero()
    fig_chain()
    fig_stereo()
    fig_snr()
    print("wrote", *sorted(p.name for p in OUT.glob("*.png")))
