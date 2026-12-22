#ifndef RUNNER_KEYBOARD_MUSIC_AUDIO_H_
#define RUNNER_KEYBOARD_MUSIC_AUDIO_H_

#include <windows.h>

#include <array>
#include <atomic>
#include <cstdint>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>

/// 「音乐键盘」的音源与混音器。
///
/// 音色全部在启动时用代码合成，不依赖外部音频资源；通过 winmm 的 waveOut
/// 直接输出 16bit 立体声 PCM。混音跑在独立线程上，UI 线程卡顿不会拖慢发声。
class KeyboardMusicAudio {
 public:
  /// 与 `lib/screens/keyboard_music_page.dart` 里的按键分类保持一致。
  enum class Sound : int {
    kNone = 0,
    kClick,
    kKick,
    kSnare,
    kHat,
    kTom,
  };

  /// 音色风格：只影响字母、数字与符号键（[Sound::kClick]）的音源，
  /// 鼓组（空格／回车／退格／Tab／Esc）在三种风格下保持一致。
  enum class Style : int {
    kTypewriter = 0,  // 打字机点击声 + 鼓组
    kMarimba,         // 木琴：五声音阶，音高随主键区位置上行
    kChip,            // 8-bit 方波芯片音
  };

  static constexpr int kStyleCount = 3;

  /// 旋律音级数量：最长一行 12 个键，大调五声音阶覆盖两个八度多一点。
  /// 每一行独立从最低音开始，行内从左到右升高，行与行之间不累积。
  static constexpr int kMelodyNotes = 12;

  static constexpr int kSampleRate = 44100;

  KeyboardMusicAudio();
  ~KeyboardMusicAudio();

  KeyboardMusicAudio(const KeyboardMusicAudio&) = delete;
  KeyboardMusicAudio& operator=(const KeyboardMusicAudio&) = delete;

  /// 打开音频设备并启动混音线程。失败时返回 false，原因见 [error]。
  bool Start(double volume);
  void Stop();
  bool IsRunning() const { return running_.load(); }

  /// 设置总音量，取值会被裁剪到 0~1。
  void SetVolume(double volume);

  /// 切换音色风格；下一次发声立即生效，正在播放的余音不受影响。
  void SetStyle(int style);
  int style() const { return style_.load(); }

  /// 由键盘钩子线程调用：只入队，不做任何耗时操作。
  /// [note] 为旋律音级下标（0~kMelodyNotes-1），-1 表示非旋律键。
  void NoteOn(Sound sound, float gain, float pan, int note = -1);

  const wchar_t* error() const { return error_; }

  /// 音频输出彻底救不回来时回调一次（在混音线程上执行，回调里不要做耗时操作）。
  /// 必须在 [Start] 之前设置；宿主用它把「键盘还在拦截但已经没声音」告诉界面。
  void SetFailureCallback(std::function<void()> callback);

  /// 诊断计数：累计写入失败次数、重开设备次数、0 未启动 / 1 运行中 / 2 失败。
  std::uint64_t write_failures() const { return write_failures_.load(); }
  int reopens() const { return reopens_.load(); }
  int state() const { return state_.load(); }

 private:
  static constexpr int kChannels = 2;
  static constexpr int kFramesPerBuffer = 512;
  static constexpr int kBufferCount = 4;
  static constexpr int kMaxVoices = 48;
  static constexpr int kSoundCount = 6;

  struct PendingNote {
    Sound sound;
    float gain;
    float pan;
    int note;
  };

  struct Voice {
    const std::vector<float>* sample = nullptr;
    double position = 0.0;
    double rate = 1.0;
    float left = 0.0f;
    float right = 0.0f;
    std::uint64_t serial = 0;
    bool active = false;
  };

  void ThreadMain();
  /// 打开（或重新打开）输出设备并预填缓冲区，成功返回 true。
  bool OpenDevice();
  /// 释放设备与缓冲区，可在任意状态下重复调用。
  void CloseDevice();
  void BuildSamples();
  void BuildMelodyNote(Style style, int note, std::vector<float>* sample);
  const std::vector<float>* SampleFor(Sound sound, int note) const;
  void MixInto(int16_t* output);
  void AddNote(const PendingNote& note);
  float NextRandom();

  std::array<std::vector<float>, kSoundCount> samples_;
  std::array<std::array<std::vector<float>, kMelodyNotes>, kStyleCount> melody_{};
  std::array<Voice, kMaxVoices> voices_;
  std::uint32_t random_state_ = 0x9E3779B9u;
  std::uint64_t next_serial_ = 0;

  std::mutex pending_mutex_;
  std::vector<PendingNote> pending_;
  std::atomic<float> volume_{0.75f};
  std::atomic<int> style_{static_cast<int>(Style::kMarimba)};

  std::thread thread_;
  std::atomic<bool> running_{false};
  std::atomic<int> state_{0};  // 0 启动中，1 运行中，2 失败
  std::atomic<std::uint64_t> write_failures_{0};
  std::atomic<int> reopens_{0};
  std::function<void()> failure_callback_;

  HWAVEOUT wave_out_ = nullptr;
  HANDLE buffer_event_ = nullptr;
  WAVEHDR headers_[kBufferCount] = {};
  std::vector<int16_t> buffers_[kBufferCount];

  const wchar_t* error_ = L"";
};

#endif  // RUNNER_KEYBOARD_MUSIC_AUDIO_H_
