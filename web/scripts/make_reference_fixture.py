#!/usr/bin/env python3
"""Генерирует SciPy golden fixture для браузерных численных тестов."""
import json
from pathlib import Path

import numpy as np
import scipy.signal

out = Path(__file__).resolve().parents[1] / 'tests' / 'fixtures' / 'scipy_reference.json'
out.parent.mkdir(parents=True, exist_ok=True)

rng = np.random.default_rng(123)
filter_input = rng.uniform(-1, 1, 512).astype(np.float64)


def butter_case(name, sample_rate):
    order = 5
    lowcut = 200.0
    highcut = 600.0
    nyq = sample_rate / 2
    sos = scipy.signal.butter(order, [lowcut / nyq, highcut / nyq], btype='band', output='sos')
    filtered = scipy.signal.sosfilt(sos, filter_input)
    return name, {
        'order': order,
        'lowcut': lowcut,
        'highcut': highcut,
        'sampleRate': sample_rate,
        'sos': sos.tolist(),
        'filterInput': filter_input.tolist(),
        'filterOutput': filtered.tolist(),
    }

butter_cases = {}
for name, fs in [('butterSos44k', 44100.0), ('butterSos48k', 48000.0), ('butterSos4k', 4000.0)]:
    key, value = butter_case(name, fs)
    butter_cases[key] = value

fs = 1024.0
nperseg = 512
length = 4096
left32 = rng.uniform(-1200, 1200, length).astype(np.float32)
right32 = rng.uniform(-1200, 1200, length).astype(np.float32)
left = left32.astype(np.float64)
right = right32.astype(np.float64)
bb = left * right
am = (left * left + right * right) / 2

f, t, sbb_full = scipy.signal.spectrogram(bb, fs=fs, nperseg=nperseg)
_, _, sam_full = scipy.signal.spectrogram(am, fs=fs, nperseg=nperseg)

max_freq = 40.0
min_freq = 2.0
max_freq_ind = np.argmax(f > max_freq)
min_freq_ind = np.argmin(f < min_freq)
fsel = f[min_freq_ind:max_freq_ind + 1]
sbb = sbb_full[min_freq_ind:max_freq_ind + 1, :]
sam = sam_full[min_freq_ind:max_freq_ind + 1, :]

window = scipy.signal.get_window(('tukey', 0.25), nperseg)

fixture = {
    **butter_cases,
    'tukey': {
        'size': nperseg,
        'alpha': 0.25,
        'first16': window[:16].tolist(),
        'last16': window[-16:].tolist(),
        'sumSquares': float(np.sum(window * window)),
    },
    'spectrogram': {
        'sampleRate': fs,
        'nperseg': nperseg,
        'minFreq': min_freq,
        'maxFreq': max_freq,
        'left': left32.tolist(),
        'right': right32.tolist(),
        'frequencies': fsel.tolist(),
        'times': t.tolist(),
        'bbPower': sbb.tolist(),
        'amPower': sam.tolist(),
        'bbSum': sbb.sum(axis=1).tolist(),
        'amSum': sam.sum(axis=1).tolist(),
    },
}
out.write_text(json.dumps(fixture, separators=(',', ':')))
print(out)
