#include "keyboard_music_audio.h"

#include <mmsystem.h>

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <utility>

namespace {

constexpr float kPi = 3.14159265358979323846f;

/// 生成样本时统一在末尾做 5ms 淡出，避免截断产生爆音。
void ApplyTailFade(std::vector<float>* sample) {
  const std::size_t length = sample->size();
  if (length == 0) {
    return;
  }
  const std::size_t fade = std::min<std::size_t>(
      length, static_cast<std::size_t>(KeyboardMusicAudio::kSampleRate * 0.005));
  if (fade == 0) {
    return;
  }
  const std::size_t start = length - fade;
  for (std::size_t i = start; i < length; ++i) {
    const float progress =
        static_cast<float>(i - start) / static_cast<float>(fade);
    (*sample)[i] *= (1.0f - progress);
  }
}

float NextWhiteNoise(std::uint32_t* state) {
  *state = *state * 1664525u + 1013904223u;
  return static_cast<float>(*state >> 8) / 8388608.0f - 1.0f;
}

int16_t ToPcm(float value) {
  const float clipped = std::tanh(value);
  return static_cast<int16_t>(std::lrint(clipped * 32767.0f));
}

}  // namespace

KeyboardMusicAudio::KeyboardMusicAudio() {
  BuildSamples();
}

KeyboardMusicAudio::~KeyboardMusicAudio() {
  Stop();
}

bool KeyboardMusicAudio::Start(double level) {
  if (running_.load()) {
    SetVolume(level);
    return true;
  }
  SetVolume(level);
  error_ = L"";
  write_failures_.store(0);
  reopens_.store(0);
  running_.store(true);
  state_.store(0);
  thread_ = std::thread(&KeyboardMusicAudio::ThreadMain, this);
  for (int i = 0; i < 200 && state_.load() == 0; ++i) {
    ::Sleep(10);
  }
  if (state_.load() != 1) {
    running_.store(false);
    if (thread_.joinable()) {
      thread_.join();
    }
    return false;
  }
  return true;
}

void KeyboardMusicAudio::Stop() {
  if (running_.exchange(false)) {
    if (buffer_event_ != nullptr) {
      ::SetEvent(buffer_event_);
    }
    if (thread_.joinable()) {
      thread_.join();
    }
  } else if (thread_.joinable()) {
    thread_.join();
  }
  state_.store(0);
}

void KeyboardMusicAudio::SetVolume(double level) {
  if (level < 0.0) {
    level = 0.0;
  } else if (level > 1.0) {
    level = 1.0;
  }
  volume_.store(static_cast<float>(level));
}

void KeyboardMusicAudio::SetStyle(int style) {
  if (style < 0 || style >= kStyleCount) {
    return;
  }
  style_.store(style);
}

void KeyboardMusicAudio::SetFailureCallback(std::function<void()> callback) {
  failure_callback_ = std::move(callback);
}

void KeyboardMusicAudio::NoteOn(Sound sound, float gain, float pan, int note) {
  if (sound == Sound::kNone || !running_.load()) {
    return;
  }
  if (pan < -1.0f) {
    pan = -1.0f;
  } else if (pan > 1.0f) {
    pan = 1.0f;
  }
  std::lock_guard<std::mutex> lock(pending_mutex_);
  pending_.push_back(PendingNote{sound, gain, pan, note});
}

float KeyboardMusicAudio::NextRandom() {
  random_state_ = random_state_ * 1664525u + 1013904223u;
  return static_cast<float>(random_state_ >> 8) / 16777216.0f;
}

bool KeyboardMusicAudio::OpenDevice() {
  WAVEFORMATEX format = {};
  format.wFormatTag = WAVE_FORMAT_PCM;
  format.nChannels = static_cast<WORD>(kChannels);
  format.nSamplesPerSec = static_cast<DWORD>(kSampleRate);
  format.wBitsPerSample = 16;
  format.nBlockAlign = static_cast<WORD>(kChannels * sizeof(int16_t));
  format.nAvgBytesPerSec = format.nSamplesPerSec * format.nBlockAlign;

  buffer_event_ = ::CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (buffer_event_ == nullptr) {
    error_ = L"创建音频事件失败";
    return false;
  }

  MMRESULT result = ::waveOutOpen(
      &wave_out_, WAVE_MAPPER, &format,
      reinterpret_cast<DWORD_PTR>(buffer_event_), 0, CALLBACK_EVENT);
  if (result != MMSYSERR_NOERROR) {
    error_ = L"无法打开音频输出设备";
    CloseDevice();
    return false;
  }

  for (int i = 0; i < kBufferCount; ++i) {
    buffers_[i].assign(static_cast<std::size_t>(kFramesPerBuffer) * kChannels,
                       0);
    headers_[i] = WAVEHDR{};
    headers_[i].lpData = reinterpret_cast<LPSTR>(buffers_[i].data());
    headers_[i].dwBufferLength = static_cast<DWORD>(
        buffers_[i].size() * sizeof(int16_t));
    ::waveOutPrepareHeader(wave_out_, &headers_[i], sizeof(WAVEHDR));
    if (::waveOutWrite(wave_out_, &headers_[i], sizeof(WAVEHDR)) !=
        MMSYSERR_NOERROR) {
      error_ = L"音频缓冲区写入失败";
      CloseDevice();
      return false;
    }
  }
  return true;
}

void KeyboardMusicAudio::CloseDevice() {
  if (wave_out_ != nullptr) {
    ::waveOutReset(wave_out_);
    for (WAVEHDR& header : headers_) {
      if ((header.dwFlags & WHDR_PREPARED) != 0) {
        ::waveOutUnprepareHeader(wave_out_, &header, sizeof(WAVEHDR));
      }
    }
    ::waveOutClose(wave_out_);
    wave_out_ = nullptr;
  }
  for (WAVEHDR& header : headers_) {
    header = WAVEHDR{};
  }
  for (std::vector<int16_t>& buffer : buffers_) {
    buffer.clear();
  }
  if (buffer_event_ != nullptr) {
    ::CloseHandle(buffer_event_);
    buffer_event_ = nullptr;
  }
}

void KeyboardMusicAudio::ThreadMain() {
  if (!OpenDevice()) {
    running_.store(false);
    state_.store(2);
    if (failure_callback_) {
      failure_callback_();
    }
    return;
  }
  state_.store(1);

  int reopen_attempts = 0;
  while (running_.load()) {
    if (buffer_event_ == nullptr) {
      // 默认输出设备被切换或拔出后，旧 waveOut 句柄再也写不进去。
      // 不重开就只有静音：钩子还在吞键盘，用户会以为「捕获被打断了」。
      ::Sleep(400);
      if (!running_.load()) {
        break;
      }
      if (OpenDevice()) {
        ++reopens_;
        reopen_attempts = 0;
        continue;
      }
      if (++reopen_attempts >= 3) {
        running_.store(false);
        state_.store(2);
        if (failure_callback_) {
          failure_callback_();
        }
        break;
      }
      continue;
    }

    const DWORD wait = ::WaitForSingleObject(buffer_event_, 200);
    if (!running_.load()) {
      break;
    }
    if (wait != WAIT_OBJECT_0) {
      continue;
    }

    bool write_failed = false;
    for (int i = 0; i < kBufferCount; ++i) {
      if ((headers_[i].dwFlags & WHDR_DONE) == 0) {
        continue;
      }
      MixInto(buffers_[i].data());
      if (::waveOutWrite(wave_out_, &headers_[i], sizeof(WAVEHDR)) !=
          MMSYSERR_NOERROR) {
        write_failures_.fetch_add(1, std::memory_order_relaxed);
        write_failed = true;
        break;
      }
    }
    // 写失败说明设备已经掉了：先收干净，下一轮从 buffer_event_ == nullptr 重开。
    if (write_failed) {
      CloseDevice();
    }
  }

  CloseDevice();

  {
    std::lock_guard<std::mutex> lock(pending_mutex_);
    pending_.clear();
  }
  for (Voice& voice : voices_) {
    voice.active = false;
  }
}

void KeyboardMusicAudio::MixInto(int16_t* output) {
  std::vector<PendingNote> incoming;
  {
    std::lock_guard<std::mutex> lock(pending_mutex_);
    if (!pending_.empty()) {
      incoming.swap(pending_);
    }
  }
  for (const PendingNote& note : incoming) {
    AddNote(note);
  }

  const float master = volume_.load();
  for (int frame = 0; frame < kFramesPerBuffer; ++frame) {
    float left = 0.0f;
    float right = 0.0f;
    for (Voice& voice : voices_) {
      if (!voice.active) {
        continue;
      }
      const std::size_t index = static_cast<std::size_t>(voice.position);
      if (index >= voice.sample->size()) {
        voice.active = false;
        continue;
      }
      const float value = (*voice.sample)[index];
      left += value * voice.left;
      right += value * voice.right;
      voice.position += voice.rate;
    }
    output[frame * kChannels] = ToPcm(left * master);
    output[frame * kChannels + 1] = ToPcm(right * master);
  }
}

const std::vector<float>* KeyboardMusicAudio::SampleFor(Sound sound,
                                                        int note) const {
  if (sound == Sound::kClick &&
      style_.load() != static_cast<int>(Style::kTypewriter)) {
    const int index = (note >= 0 && note < kMelodyNotes) ? note : 0;
    return &melody_[style_.load()][index];
  }
  const int index = static_cast<int>(sound);
  if (index <= 0 || index >= kSoundCount) {
    return nullptr;
  }
  return &samples_[index];
}

void KeyboardMusicAudio::AddNote(const PendingNote& note) {
  const std::vector<float>* sample = SampleFor(note.sound, note.note);
  if (sample == nullptr || sample->empty()) {
    return;
  }

  Voice* target = nullptr;
  for (Voice& voice : voices_) {
    if (!voice.active) {
      target = &voice;
      break;
    }
  }
  if (target == nullptr) {
    // 声部用满时抢占最早触发的一路，保证新按键一定有声。
    std::uint64_t oldest = std::numeric_limits<std::uint64_t>::max();
    for (Voice& voice : voices_) {
      if (voice.serial < oldest) {
        oldest = voice.serial;
        target = &voice;
      }
    }
  }
  if (target == nullptr) {
    return;
  }

  // 点按音做轻微随机变调，避免连续打字听起来像机械循环；
  // 旋律音本身已有固定音高，只留极小的抖动。
  float spread = 0.04f;
  if (note.sound == Sound::kClick) {
    spread = style_.load() == static_cast<int>(Style::kTypewriter) ? 0.18f
                                                                  : 0.012f;
  }
  target->sample = sample;
  target->position = 0.0;
  target->rate = 1.0 - spread * 0.5 + NextRandom() * spread;
  const float angle = (note.pan + 1.0f) * (kPi * 0.25f);
  target->left = std::cos(angle) * note.gain;
  target->right = std::sin(angle) * note.gain;
  target->serial = ++next_serial_;
  target->active = true;
}

void KeyboardMusicAudio::BuildSamples() {
  std::uint32_t noise_state = 0x51ED2701u;

  // 打字机按键：高频噪声 + 一小段快速下滑的木质感共鸣。
  {
    std::vector<float>& sample = samples_[static_cast<int>(Sound::kClick)];
    const int length = static_cast<int>(kSampleRate * 0.055);
    sample.resize(static_cast<std::size_t>(length));
    float previous = 0.0f;
    float phase = 0.0f;
    for (int i = 0; i < length; ++i) {
      const float seconds = static_cast<float>(i) / kSampleRate;
      const float white = NextWhiteNoise(&noise_state);
      const float high_passed = white - 0.9f * previous;
      previous = white;
      const float body_frequency =
          150.0f + 130.0f * std::exp(-seconds * 45.0f);
      phase += 2.0f * kPi * body_frequency / kSampleRate;
      const float body =
          std::sin(phase) * std::exp(-seconds * 82.0f) * 0.35f;
      const float transient =
          high_passed * std::exp(-seconds * 95.0f) * 0.55f;
      sample[i] = transient + body;
    }
    ApplyTailFade(&sample);
  }

  // 底鼓：低频正弦从 165Hz 快速滑到 45Hz。
  {
    std::vector<float>& sample = samples_[static_cast<int>(Sound::kKick)];
    const int length = static_cast<int>(kSampleRate * 0.38);
    sample.resize(static_cast<std::size_t>(length));
    float phase = 0.0f;
    for (int i = 0; i < length; ++i) {
      const float seconds = static_cast<float>(i) / kSampleRate;
      const float frequency = 45.0f + 120.0f * std::exp(-seconds * 18.0f);
      phase += 2.0f * kPi * frequency / kSampleRate;
      sample[i] = std::sin(phase) * std::exp(-seconds * 7.5f) * 0.9f;
    }
    ApplyTailFade(&sample);
  }

  // 军鼓：噪声主体 + 185Hz 鼓腔。
  {
    std::vector<float>& sample = samples_[static_cast<int>(Sound::kSnare)];
    const int length = static_cast<int>(kSampleRate * 0.22);
    sample.resize(static_cast<std::size_t>(length));
    float phase = 0.0f;
    for (int i = 0; i < length; ++i) {
      const float seconds = static_cast<float>(i) / kSampleRate;
      const float noise = NextWhiteNoise(&noise_state);
      phase += 2.0f * kPi * 185.0f / kSampleRate;
      sample[i] = noise * std::exp(-seconds * 24.0f) * 0.55f +
                  std::sin(phase) * std::exp(-seconds * 30.0f) * 0.25f;
    }
    ApplyTailFade(&sample);
  }

  // 踩镲：高通噪声，收得很快。
  {
    std::vector<float>& sample = samples_[static_cast<int>(Sound::kHat)];
    const int length = static_cast<int>(kSampleRate * 0.07);
    sample.resize(static_cast<std::size_t>(length));
    float previous = 0.0f;
    for (int i = 0; i < length; ++i) {
      const float seconds = static_cast<float>(i) / kSampleRate;
      const float white = NextWhiteNoise(&noise_state);
      const float high_passed = white - 0.92f * previous;
      previous = white;
      sample[i] = high_passed * std::exp(-seconds * 88.0f) * 0.45f;
    }
    ApplyTailFade(&sample);
  }

  // 嗵鼓：中频下滑，介于底鼓与军鼓之间。
  {
    std::vector<float>& sample = samples_[static_cast<int>(Sound::kTom)];
    const int length = static_cast<int>(kSampleRate * 0.28);
    sample.resize(static_cast<std::size_t>(length));
    float phase = 0.0f;
    for (int i = 0; i < length; ++i) {
      const float seconds = static_cast<float>(i) / kSampleRate;
      const float frequency = 115.0f + 95.0f * std::exp(-seconds * 13.0f);
      phase += 2.0f * kPi * frequency / kSampleRate;
      sample[i] = std::sin(phase) * std::exp(-seconds * 10.0f) * 0.7f;
    }
    ApplyTailFade(&sample);
  }

  // 旋律音源：木琴与 8-bit 芯片音，各生成五声音阶三个八度。
  for (int style = static_cast<int>(Style::kMarimba); style < kStyleCount;
       ++style) {
    for (int note = 0; note < kMelodyNotes; ++note) {
      BuildMelodyNote(static_cast<Style>(style), note, &melody_[style][note]);
    }
  }
}

void KeyboardMusicAudio::BuildMelodyNote(Style style,
                                         int note,
                                         std::vector<float>* sample) {
  // 大调五声音阶（C D E G A），从 C3 起，三个八度。
  static const int kDegrees[5] = {0, 2, 4, 7, 9};
  const int semitone = (note / 5) * 12 + kDegrees[note % 5];
  const float frequency =
      130.81f * std::pow(2.0f, static_cast<float>(semitone) / 12.0f);

  if (style == Style::kChip) {
    // 8-bit：方波 + 很快的衰减，带一点廉价的复古感。
    const int length = static_cast<int>(kSampleRate * 0.16);
    sample->assign(static_cast<std::size_t>(length), 0.0f);
    for (int i = 0; i < length; ++i) {
      const float seconds = static_cast<float>(i) / kSampleRate;
      const float phase = std::fmod(frequency * seconds, 1.0f);
      const float square = phase < 0.5f ? 1.0f : -1.0f;
      (*sample)[i] = square * std::exp(-seconds * 16.0f) * 0.32f;
    }
    ApplyTailFade(sample);
    return;
  }

  // 木琴：基频 + 四倍泛音，快速衰减，加一点敲击噪声瞬态。
  const int length = static_cast<int>(kSampleRate * 0.34);
  sample->assign(static_cast<std::size_t>(length), 0.0f);
  std::uint32_t noise_state =
      0x2545F491u + static_cast<std::uint32_t>(note) * 2654435761u;
  for (int i = 0; i < length; ++i) {
    const float seconds = static_cast<float>(i) / kSampleRate;
    const float body =
        std::sin(2.0f * kPi * frequency * seconds) * std::exp(-seconds * 7.5f);
    const float overtone = std::sin(2.0f * kPi * frequency * 4.0f * seconds) *
                           std::exp(-seconds * 26.0f);
    const float transient =
        NextWhiteNoise(&noise_state) * std::exp(-seconds * 120.0f) * 0.25f;
    (*sample)[i] = body * 0.62f + overtone * 0.16f + transient;
  }
  ApplyTailFade(sample);
}
