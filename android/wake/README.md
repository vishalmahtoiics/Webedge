# The wake models

How `app/src/main/assets/wake/vasu.onnx` was made, so it can be made again.
It is a small network over openWakeWord's speech features; the features come from
its `melspectrogram.onnx` and `embedding_model.onnx` (release v0.5.1, Apache-2.0).

It wakes on "Vasu suno" and "Hey Vasu", not on "Vasu" alone. Nobody's recordings of
the phrases were used. It learned them from computer voices
(Piper: three Hindi voices and the 904 of `en_US-libritts_r`), with changed pitch and
speed, room echo, noise and other people talking. It learned what is *not* a phrase
from the name alone, either half with other words, and sentences with near misses by the same voices, and from real people:
[FLEURS](https://huggingface.co/datasets/google/fleurs) Hindi and Urdu (CC BY 4.0)
and [Speech Commands](https://www.tensorflow.org/datasets/catalog/speech_commands) (CC BY 4.0).

In an empty folder with those models and sets (`sc/`, `fl/hi_in/`, `fl/ur_pk/`), and
`pip install "sherpa-onnx<1.13" onnxruntime onnx scipy soundfile numpy`:

```bash
python clips.py                 # the name and near misses, by themselves and in sentences
python features.py real && python features.py syn
python features_urdu.py && python features_extra.py && python near_misses.py
python phrases.py clips && python phrases.py features
python train.py                 # leaves one Hindi voice out, to measure on it
python train.py final && python export.py final.pkl vasu.onnx
```

What was measured, with the setting on Normally (0.5, twice in a row), on voices left
out of training and mostly with noise added:

| | |
|---|---|
| Hears a phrase from a Hindi voice | 86% |
| Hears a phrase from 154 English-speaker voices | 97% |
| Wakes on "Vasu" alone | under 1% |
| Wakes on near misses, such as "Raju suno" | 2% |
| Wakes wrongly in real talk, before the voice is checked | every 2 hours in Hindi, twice an hour in Urdu |

The shipped model learned from that Hindi voice too, so there is none left to measure it on.

## The voice

`voice.onnx` is 3D-Speaker's CAM++ (`speech_campplus_sv_zh_en_16k-common_advanced`,
Apache-2.0), from the sherpa-onnx release `speaker-recongition-models`, made half the size
by `voice.py`. `voice/VoicePrint.kt` compares the phrase just heard with six said by the owner.

Measured at the three settings (0.38, 0.44, 0.52), after three examples each:

| | Let in, the owner | Let in, somebody else saying the same words |
|---|---|---|
| 80 real people, Speech Commands, quiet | about 99% | under 1% |
| The same, in noise (5 to 15 dB) | 87 to 95% | under 1% |
| Computer voices saying the phrases, quiet | 80 to 96% | 3 to 16% |
| The same, in noise | 50 to 73% | 2 to 10% |

Computer voices made by one model are more alike than people are, and the real recordings
were each made on the person's own microphone, which makes them easier to tell apart. A
home with one tablet lies between the two. Relatives were not measured. Nor was a real
person saying the phrases to a real tablet.
