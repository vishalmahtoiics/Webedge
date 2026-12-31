# The "Vasu" wake model

How `app/src/main/assets/wake/vasu.onnx` was made, so it can be made again.
It is a small network over openWakeWord's speech features; the features come from
its `melspectrogram.onnx` and `embedding_model.onnx` (release v0.5.1, Apache-2.0).

Nobody's recordings of the name were used. It learned "Vasu" from computer voices
(Piper: three Hindi voices and the 904 of `en_US-libritts_r`), with changed pitch and
speed, room echo, noise and other people talking. It learned what is *not* the name
from sentences with near misses by the same voices, and from real people:
[FLEURS](https://huggingface.co/datasets/google/fleurs) Hindi and Urdu (CC BY 4.0)
and [Speech Commands](https://www.tensorflow.org/datasets/catalog/speech_commands) (CC BY 4.0).

In an empty folder with those models and sets (`sc/`, `fl/hi_in/`, `fl/ur_pk/`), and
`pip install "sherpa-onnx<1.13" onnxruntime onnx scipy soundfile numpy`:

```bash
python clips.py                 # the spoken names and near misses
python features.py real && python features.py syn
python features_urdu.py && python features_extra.py && python near_misses.py
python train.py                 # leaves one Hindi voice out, to measure on it
python train.py final && python export.py final.pkl vasu.onnx
```

What was measured, with the setting on Normally (0.5, twice in a row):

| | In quiet | Mostly in noise |
|---|---|---|
| Hears a Hindi voice left out of training | 87% | 73% |
| Hears 154 English-speaker voices left out of training | 99% | 94% |

The shipped model learned from that Hindi voice too, so there is none left to
measure it on. On 3.6 hours of real people talking in Hindi and Urdu, also left
out, it woke wrongly 4 times; on Easily (0.35) 9 times, on Strictly (0.8) once.
Words very close to the name, such as "Basu" and "Vasudev", can wake it.

Not measured: a real person saying the name to a real tablet. The three settings
are in `voice/WakeWord.kt`.
