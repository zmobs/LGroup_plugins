// 音乐键盘 sidecar：独立进程持有全局键盘钩子与 waveOut 音源。
//
// 协议：stdio 行分隔 JSON（见 desktop/doc/native-plugin-platform-adr.md）。
// 这个文件刻意不依赖 Flutter / Dart，只依赖 Win32 SDK 与 keyboard_music_audio。

#include <windows.h>

#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "keyboard_music_audio.h"

namespace {

constexpr UINT kFlushMessage = WM_APP + 0x11;
constexpr UINT kCommandMessage = WM_APP + 0x12;
constexpr UINT kAudioLostMessage = WM_APP + 0x13;
constexpr UINT kHookExitMessage = WM_APP + 0x14;
constexpr UINT kEmergencyMessage = WM_APP + 0x15;
constexpr UINT kTimerId = 1;

std::mutex g_out_mutex;

void EmitLine(const std::string& line) {
  std::lock_guard<std::mutex> lock(g_out_mutex);
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

std::string JsonEscape(const std::string& value) {
  std::string out;
  out.reserve(value.size() + 8);
  for (char ch : value) {
    switch (ch) {
      case '"':
        out += "\\\"";
        break;
      case '\\':
        out += "\\\\";
        break;
      case '\n':
        out += "\\n";
        break;
      case '\r':
        out += "\\r";
        break;
      case '\t':
        out += "\\t";
        break;
      default:
        out += ch;
    }
  }
  return out;
}

void EmitResponse(int id, bool ok, const std::string& state,
                  const std::string& code = "", const std::string& message = "") {
  std::string line = "{\"id\":" + std::to_string(id) + ",\"ok\":";
  line += ok ? "true" : "false";
  line += ",\"state\":" + (state.empty() ? "{}" : state);
  if (!code.empty()) {
    line += ",\"code\":\"" + JsonEscape(code) + "\"";
  }
  if (!message.empty()) {
    line += ",\"message\":\"" + JsonEscape(message) + "\"";
  }
  line += "}";
  EmitLine(line);
}

void EmitStopped(const char* reason) {
  EmitLine(std::string("{\"event\":\"stopped\",\"reason\":\"") + reason + "\"}");
}

std::string ReadStringField(const std::string& json, const std::string& key) {
  const std::string needle = "\"" + key + "\":";
  const size_t pos = json.find(needle);
  if (pos == std::string::npos) {
    return {};
  }
  size_t index = pos + needle.size();
  while (index < json.size() && (json[index] == ' ' || json[index] == '\t')) {
    ++index;
  }
  if (index >= json.size() || json[index] != '"') {
    return {};
  }
  ++index;
  std::string out;
  bool escaped = false;
  for (; index < json.size(); ++index) {
    const char ch = json[index];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch == '\\') {
      escaped = true;
      continue;
    }
    if (ch == '"') {
      break;
    }
    out += ch;
  }
  return out;
}

double ReadNumberField(const std::string& json, const std::string& key,
                       double fallback) {
  const std::string needle = "\"" + key + "\":";
  const size_t pos = json.find(needle);
  if (pos == std::string::npos) {
    return fallback;
  }
  const char* start = json.c_str() + pos + needle.size();
  char* end = nullptr;
  const double value = std::strtod(start, &end);
  if (end == start) {
    return fallback;
  }
  return value;
}

int ReadIntField(const std::string& json, const std::string& key, int fallback) {
  return static_cast<int>(ReadNumberField(json, key, static_cast<double>(fallback)));
}

int ReadId(const std::string& json) {
  return ReadIntField(json, "id", -1);
}

KeyboardMusicAudio::Style ParseStyle(const std::string& value) {
  if (value == "typewriter") {
    return KeyboardMusicAudio::Style::kTypewriter;
  }
  if (value == "chip") {
    return KeyboardMusicAudio::Style::kChip;
  }
  return KeyboardMusicAudio::Style::kMarimba;
}

struct SoundSpec {
  KeyboardMusicAudio::Sound sound = KeyboardMusicAudio::Sound::kClick;
  float gain = 0.55f;
  float pan = 0.0f;
};

float PanForScan(int scan) {
  struct Row {
    int start;
    int end;
  };
  static const Row kRows[] = {
      {0x02, 0x0D},
      {0x10, 0x1B},
      {0x1E, 0x28},
      {0x2C, 0x35},
  };
  for (const Row& row : kRows) {
    if (scan < row.start || scan > row.end) {
      continue;
    }
    const float position = static_cast<float>(scan - row.start) /
                           static_cast<float>(row.end - row.start);
    return position * 1.4f - 0.7f;
  }
  return 0.0f;
}

int MelodyNoteForScan(int scan) {
  struct Range {
    int start;
    int end;
  };
  static const Range kRanges[] = {
      {0x02, 0x0D},
      {0x10, 0x1B},
      {0x1E, 0x28},
      {0x2C, 0x35},
  };
  for (const Range& range : kRanges) {
    if (scan >= range.start && scan <= range.end) {
      const int index = scan - range.start;
      return index < KeyboardMusicAudio::kMelodyNotes
                 ? index
                 : KeyboardMusicAudio::kMelodyNotes - 1;
    }
  }
  return 0;
}

SoundSpec SoundFor(int vk, int scan) {
  SoundSpec spec;
  switch (vk) {
    case VK_SPACE:
      spec.sound = KeyboardMusicAudio::Sound::kKick;
      spec.gain = 0.85f;
      break;
    case VK_RETURN:
      spec.sound = KeyboardMusicAudio::Sound::kSnare;
      spec.gain = 0.8f;
      spec.pan = 0.25f;
      break;
    case VK_BACK:
      spec.sound = KeyboardMusicAudio::Sound::kHat;
      spec.gain = 0.7f;
      spec.pan = -0.25f;
      break;
    case VK_TAB:
      spec.sound = KeyboardMusicAudio::Sound::kTom;
      spec.gain = 0.8f;
      spec.pan = 0.35f;
      break;
    case VK_ESCAPE:
      spec.sound = KeyboardMusicAudio::Sound::kTom;
      spec.gain = 0.65f;
      spec.pan = -0.45f;
      break;
    case VK_LSHIFT:
    case VK_RSHIFT:
    case VK_LCONTROL:
    case VK_RCONTROL:
    case VK_LMENU:
    case VK_RMENU:
    case VK_LWIN:
    case VK_RWIN:
    case VK_CAPITAL:
    case VK_APPS:
      spec.sound = KeyboardMusicAudio::Sound::kNone;
      break;
    default:
      spec.sound = KeyboardMusicAudio::Sound::kClick;
      spec.pan = PanForScan(scan);
      break;
  }
  return spec;
}

class Sidecar {
 public:
  Sidecar(HWND window, std::string plugin_id)
      : window_(window), plugin_id_(std::move(plugin_id)) {
    audio_.SetFailureCallback(
        [this]() { ::PostMessageW(window_, kAudioLostMessage, 0, 0); });
  }

  ~Sidecar() { StopInternal(); }

  bool Start(double volume, KeyboardMusicAudio::Style style) {
    if (running_.load()) {
      audio_.SetVolume(NormalizeVolume(volume));
      audio_.SetStyle(static_cast<int>(style));
      return true;
    }
    audio_.SetStyle(static_cast<int>(style));
    if (!audio_.Start(NormalizeVolume(volume))) {
      failure_ = "audio";
      return false;
    }
    {
      std::lock_guard<std::mutex> lock(pressed_mutex_);
      for (bool& pressed : pressed_) {
        pressed = false;
      }
    }
    ctrl_down_ = false;
    alt_down_ = false;
    hook_events_.store(0);
    last_hook_tick_.store(0);
    injected_events_.store(0);
    enabled_.store(true);
    running_.store(true);
    dirty_.store(true);
    hook_ready_.store(false);
    hook_installed_.store(false);
    instance_.store(nullptr);
    hook_thread_ = std::thread(&Sidecar::HookThreadMain, this);
    for (int i = 0; i < 300 && !hook_ready_.load(); ++i) {
      ::Sleep(10);
    }
    if (!hook_installed_.load()) {
      failure_ = "hook";
      StopInternal();
      return false;
    }
    ::SetTimer(window_, kTimerId, 16, nullptr);
    return true;
  }

  void StopInternal() {
    running_.store(false);
    enabled_.store(false);
    ::KillTimer(window_, kTimerId);
    if (hook_thread_id_ != 0) {
      ::PostThreadMessageW(hook_thread_id_, WM_QUIT, 0, 0);
    }
    if (hook_thread_.joinable()) {
      hook_thread_.join();
    }
    hook_thread_id_ = 0;
    hook_installed_.store(false);
    audio_.Stop();
    {
      std::lock_guard<std::mutex> lock(pressed_mutex_);
      for (bool& pressed : pressed_) {
        pressed = false;
      }
    }
    EmitPressed();
    dirty_.store(false);
  }

  void FlushPressed() {
    if (!dirty_.exchange(false)) {
      return;
    }
    EmitPressed();
  }

  void HandleCommand(const std::string& line) {
    const int id = ReadId(line);
    const std::string cmd = ReadStringField(line, "cmd");
    if (cmd == "start") {
      const double volume = ReadNumberField(line, "volume", 0.75);
      const std::string style = ReadStringField(line, "style");
      const bool ok = Start(volume, ParseStyle(style));
      EmitResponse(id, ok, ok ? "{\"running\":true}" : "{\"running\":false}",
                   ok ? "" : (failure_ == "hook" ? "capture_failed" : "audio_failed"),
                   ok ? "" : (failure_ == "hook" ? "全局键盘钩子安装失败" : "音频设备打开失败"));
      return;
    }
    if (cmd == "stop") {
      StopInternal();
      EmitResponse(id, true, "{\"running\":false}");
      return;
    }
    if (cmd == "set_style") {
      audio_.SetStyle(static_cast<int>(ParseStyle(ReadStringField(line, "style"))));
      EmitResponse(id, true, "{}");
      return;
    }
    if (cmd == "set_volume") {
      audio_.SetVolume(NormalizeVolume(ReadNumberField(line, "volume", 0.75)));
      EmitResponse(id, true, "{}");
      return;
    }
    if (cmd == "play_note") {
      const int vk = ReadIntField(line, "vk", -1);
      const int scan = ReadIntField(line, "scan", 0);
      const bool ok = PlayNote(vk, scan);
      EmitResponse(id, ok, "{}", ok ? "" : "bad_params");
      return;
    }
    if (cmd == "diagnostics") {
      EmitResponse(id, true, DiagnosticsJson());
      return;
    }
    if (cmd == "shutdown") {
      EmitResponse(id, true, "{}");
      ::PostQuitMessage(0);
      return;
    }
    EmitResponse(id, false, "{}", "unknown_command", "未知命令");
  }

  void EmergencyStop() {
    if (!running_.exchange(false)) {
      return;
    }
    enabled_.store(false);
    EmitStopped("emergency");
    StopInternal();
  }

  void HookExited() {
    if (!running_.exchange(false)) {
      return;
    }
    enabled_.store(false);
    EmitStopped("hookexit");
    StopInternal();
  }

  void AudioLost() {
    if (!running_.exchange(false)) {
      return;
    }
    enabled_.store(false);
    EmitStopped("audiolost");
    StopInternal();
  }

  void PowerSuspend() {
    if (!running_.exchange(false)) {
      return;
    }
    enabled_.store(false);
    EmitStopped("systemSleep");
    StopInternal();
  }

  bool running() const { return running_.load(); }

  void HandleWindowMessage(UINT message) {
    switch (message) {
      case WM_TIMER:
        if (running_.load()) {
          FlushPressed();
        }
        return;
      case kFlushMessage:
        FlushPressed();
        return;
      case kAudioLostMessage:
        AudioLost();
        return;
      case kHookExitMessage:
        HookExited();
        return;
      case kEmergencyMessage:
        EmergencyStop();
        return;
    }
  }

 private:
  static double NormalizeVolume(double value) {
    if (value > 1.0) {
      value /= 100.0;
    }
    if (value < 0.0) {
      return 0.0;
    }
    if (value > 1.0) {
      return 1.0;
    }
    return value;
  }

  void EmitPressed() {
    std::lock_guard<std::mutex> lock(pressed_mutex_);
    std::string list = "[";
    bool first = true;
    for (int vk = 0; vk < 256; ++vk) {
      if (!pressed_[vk]) {
        continue;
      }
      if (!first) {
        list += ",";
      }
      list += "\"" + std::to_string(vk) + "\"";
      first = false;
    }
    list += "]";
    EmitLine("{\"event\":\"state\",\"field\":\"pressed\",\"value\":" + list + "}");
  }

  std::string DiagnosticsJson() const {
    const DWORD last = last_hook_tick_.load();
    const long long since = last == 0 ? -1 : static_cast<long long>(::GetTickCount() - last);
    std::string json = "{";
    json += "\"running\":" + std::string(running_.load() ? "true" : "false");
    json += ",\"hookAlive\":" + std::string(hook_installed_.load() ? "true" : "false");
    json += ",\"hookEvents\":" + std::to_string(hook_events_.load());
    json += ",\"injectedEvents\":" + std::to_string(injected_events_.load());
    json += ",\"msSinceLastHook\":" + std::to_string(since);
    json += ",\"audioRunning\":" + std::string(audio_.IsRunning() ? "true" : "false");
    json += ",\"audioState\":" + std::to_string(audio_.state());
    json += ",\"audioWriteFailures\":" + std::to_string(audio_.write_failures());
    json += ",\"audioReopens\":" + std::to_string(audio_.reopens());
    json += "}";
    return json;
  }

  bool PlayNote(int vk, int scan) {
    if (vk < 0 || vk > 255 || !audio_.IsRunning()) {
      return false;
    }
    const SoundSpec spec = SoundFor(vk, scan);
    if (spec.sound == KeyboardMusicAudio::Sound::kNone) {
      return false;
    }
    const int note = spec.sound == KeyboardMusicAudio::Sound::kClick
                         ? MelodyNoteForScan(scan)
                         : -1;
    audio_.NoteOn(spec.sound, spec.gain, spec.pan, note);
    return true;
  }

  void DispatchKey(int vk, int scan, bool down) {
    if (vk < 0 || vk > 255) {
      return;
    }
    if (vk == VK_CONTROL || vk == VK_LCONTROL || vk == VK_RCONTROL) {
      ctrl_down_ = down;
    } else if (vk == VK_MENU || vk == VK_LMENU || vk == VK_RMENU) {
      alt_down_ = down;
    }
    if (down && ctrl_down_ && alt_down_ && vk == 'Q') {
      enabled_.store(false);
      ::PostMessageW(window_, kEmergencyMessage, 0, 0);
      return;
    }
    {
      std::lock_guard<std::mutex> lock(pressed_mutex_);
      if (down) {
        if (pressed_[vk]) {
          return;
        }
        pressed_[vk] = true;
      } else {
        pressed_[vk] = false;
      }
    }
    if (down) {
      const SoundSpec spec = SoundFor(vk, scan);
      if (spec.sound != KeyboardMusicAudio::Sound::kNone) {
        const int note = spec.sound == KeyboardMusicAudio::Sound::kClick
                             ? MelodyNoteForScan(scan)
                             : -1;
        audio_.NoteOn(spec.sound, spec.gain, spec.pan, note);
      }
    }
    dirty_.store(true);
    if (!flush_posted_.exchange(true)) {
      ::PostMessageW(window_, kFlushMessage, 0, 0);
    }
    flush_posted_.store(false);
  }

  static LRESULT CALLBACK LowLevelKeyboardProc(int code, WPARAM wparam, LPARAM lparam) {
    Sidecar* self = instance_.load();
    if (code == HC_ACTION && self != nullptr) {
      const auto* info = reinterpret_cast<const KBDLLHOOKSTRUCT*>(lparam);
      self->hook_events_.fetch_add(1);
      self->last_hook_tick_.store(::GetTickCount());
      if (info != nullptr && (info->flags & LLKHF_INJECTED) != 0) {
        self->injected_events_.fetch_add(1);
      }
      if (info != nullptr && self->enabled_.load()) {
        const bool down = wparam == WM_KEYDOWN || wparam == WM_SYSKEYDOWN;
        self->DispatchKey(static_cast<int>(info->vkCode),
                          static_cast<int>(info->scanCode), down);
        return 1;
      }
    }
    return ::CallNextHookEx(nullptr, code, wparam, lparam);
  }

  void HookThreadMain() {
    MSG message = {};
    ::PeekMessageW(&message, nullptr, 0, 0, PM_NOREMOVE);
    hook_thread_id_ = ::GetCurrentThreadId();
    instance_.store(this);
    HHOOK hook = ::SetWindowsHookExW(WH_KEYBOARD_LL, &Sidecar::LowLevelKeyboardProc,
                                     ::GetModuleHandleW(nullptr), 0);
    hook_installed_.store(hook != nullptr);
    hook_ready_.store(true);
    if (hook == nullptr) {
      instance_.store(nullptr);
      return;
    }
    while (::GetMessageW(&message, nullptr, 0, 0) > 0) {
      ::TranslateMessage(&message);
      ::DispatchMessageW(&message);
    }
    ::UnhookWindowsHookEx(hook);
    instance_.store(nullptr);
    hook_installed_.store(false);
    if (running_.load()) {
      ::PostMessageW(window_, kHookExitMessage, 0, 0);
    }
  }

  HWND window_ = nullptr;
  std::string plugin_id_;
  KeyboardMusicAudio audio_;
  std::thread hook_thread_;
  DWORD hook_thread_id_ = 0;
  std::atomic<bool> hook_ready_{false};
  std::atomic<bool> hook_installed_{false};
  std::atomic<bool> running_{false};
  std::atomic<bool> enabled_{false};
  std::atomic<bool> dirty_{false};
  std::atomic<bool> flush_posted_{false};
  std::atomic<std::uint64_t> hook_events_{0};
  std::atomic<DWORD> last_hook_tick_{0};
  std::atomic<std::uint64_t> injected_events_{0};
  std::atomic<Sidecar*> instance_{nullptr};
  std::mutex pressed_mutex_;
  bool pressed_[256] = {};
  bool ctrl_down_ = false;
  bool alt_down_ = false;
  std::string failure_;

  static std::atomic<Sidecar*> instance_;
};

std::atomic<Sidecar*> Sidecar::instance_{nullptr};

HWND g_window = nullptr;
Sidecar* g_sidecar = nullptr;

LRESULT CALLBACK WindowProc(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam) {
  if (message == WM_POWERBROADCAST) {
    if (wparam == PBT_APMSUSPEND && g_sidecar != nullptr) {
      g_sidecar->PowerSuspend();
    }
    return TRUE;
  }
  if (g_sidecar != nullptr) {
    g_sidecar->HandleWindowMessage(message);
  }
  if (message == WM_DESTROY) {
    ::PostQuitMessage(0);
    return 0;
  }
  return ::DefWindowProcW(hwnd, message, wparam, lparam);
}

std::string ReadArg(int argc, char** argv, const char* key) {
  for (int i = 1; i + 1 < argc; ++i) {
    if (std::strcmp(argv[i], key) == 0) {
      return argv[i + 1];
    }
  }
  return {};
}

}  // namespace

int main(int argc, char** argv) {
  const std::string plugin_id = ReadArg(argc, argv, "--plugin-id");
  const std::string parent_raw = ReadArg(argc, argv, "--parent-pid");
  EmitLine("{\"event\":\"ready\",\"abiVersion\":1,\"pluginId\":\"" +
           JsonEscape(plugin_id) + "\",\"version\":\"2.1.0\"}");

  WNDCLASSW wc = {};
  wc.lpfnWndProc = WindowProc;
  wc.hInstance = ::GetModuleHandleW(nullptr);
  wc.lpszClassName = L"DoBuilderKeyboardSidecar";
  ::RegisterClassW(&wc);
  g_window = ::CreateWindowExW(0, wc.lpszClassName, L"", WS_POPUP, 0, 0, 0, 0,
                               nullptr, nullptr, wc.hInstance, nullptr);
  if (g_window == nullptr) {
    EmitStopped("window");
    return 2;
  }
  Sidecar sidecar(g_window, plugin_id);
  g_sidecar = &sidecar;

  if (!parent_raw.empty()) {
    const DWORD parent_pid = static_cast<DWORD>(std::strtoul(parent_raw.c_str(), nullptr, 10));
    HANDLE parent = ::OpenProcess(SYNCHRONIZE, FALSE, parent_pid);
    if (parent != nullptr) {
      std::thread([parent, g_window]() {
        ::WaitForSingleObject(parent, INFINITE);
        ::CloseHandle(parent);
        ::PostMessageW(g_window, WM_CLOSE, 0, 0);
      }).detach();
    }
  }

  std::thread([g_window]() {
    std::string line;
    char buffer[4096];
    while (std::fgets(buffer, sizeof(buffer), stdin) != nullptr) {
      line = buffer;
      while (!line.empty() && (line.back() == '\n' || line.back() == '\r')) {
        line.pop_back();
      }
      if (line.empty()) {
        continue;
      }
      // 命令统一交给窗口线程，避免和钩子/音频线程抢状态。
      auto* payload = new std::string(std::move(line));
      ::PostMessageW(g_window, kCommandMessage, 0, reinterpret_cast<LPARAM>(payload));
    }
    ::PostMessageW(g_window, WM_CLOSE, 0, 0);
  }).detach();

  MSG message = {};
  while (::GetMessageW(&message, nullptr, 0, 0) > 0) {
    if (message.message == kCommandMessage) {
      auto* payload = reinterpret_cast<std::string*>(message.lParam);
      if (payload != nullptr) {
        sidecar.HandleCommand(*payload);
        delete payload;
      }
      continue;
    }
    ::TranslateMessage(&message);
    ::DispatchMessageW(&message);
  }

  sidecar.StopInternal();
  g_sidecar = nullptr;
  if (g_window != nullptr) {
    ::DestroyWindow(g_window);
    g_window = nullptr;
  }
  return 0;
}
