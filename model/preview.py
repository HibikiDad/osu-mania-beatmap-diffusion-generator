"""把譜面矩陣畫成圖片：上排是真人譜面，下排是生成的譜面。"""
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

plt.rcParams["font.sans-serif"] = ["Microsoft JhengHei"]


def draw(ax, matrix):
    """時間由下往上"""
    rows = len(matrix)
    for y in range(0, rows + 1, 12):
        ax.axhline(y, color="#555" if y % 48 == 0 else "#2a2a2a", lw=0.8 if y % 48 == 0 else 0.4, zorder=0)
    for col in range(matrix.shape[1]):
        color = "#e8e8e8" if col in (0, 3) else "#5bb8ff"
        hold = np.flatnonzero(matrix[:, col] == 2)
        if len(hold):
            ax.bar(np.full(len(hold), col), 1.05, 0.5, bottom=hold, color=color, alpha=0.5, lw=0)
        note = np.flatnonzero(matrix[:, col] == 1)
        if len(note):
            ax.bar(np.full(len(note), col), 2.2, 0.85, bottom=note, color=color, lw=0)
    ax.set(xlim=(-0.6, 3.6), ylim=(0, rows), xticks=[], yticks=[], facecolor="#111")


def compare(real, made, path):
    n = len(real)
    fig, axes = plt.subplots(2, n, figsize=(1.7 * n, 18), squeeze=False)
    for i in range(n):
        for row, (name, m) in enumerate((("真人", real[i]), ("生成", made[i]))):
            draw(axes[row, i], m)
            axes[row, i].set_title(f"{name} {i + 1}", fontsize=9)
    fig.tight_layout()
    fig.savefig(path, dpi=75)
    plt.close(fig)
