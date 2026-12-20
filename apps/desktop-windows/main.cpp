#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <bcrypt.h>
#include <rpc.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <wrl.h>
#include "WebView2.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <iomanip>
#include <mutex>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#pragma comment(lib, "user32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "rpcrt4.lib")

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

static constexpr const wchar_t* kWindowClass = L"DualLeafMainWindow";
static constexpr const wchar_t* kMutexName = L"Local\\DualLeafDesktopSingleInstance";
static constexpr const wchar_t* kRegPath = L"Software\\DualLeaf";

// --- UTF-8 / UTF-16 helpers ---
static std::string WideToUtf8(const std::wstring& ws) {
  if (ws.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, ws.data(), (int)ws.size(), nullptr, 0, nullptr, nullptr);
  std::string out(n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, ws.data(), (int)ws.size(), out.data(), n, nullptr, nullptr);
  return out;
}

static std::wstring Utf8ToWide(const std::string& s) {
  if (s.empty()) return {};
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
  std::wstring out(n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n);
  return out;
}

// --- Minimal strict JSON helpers for IPC ---
static std::string JsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  out.push_back('"');
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back((char)c);
        }
    }
  }
  out.push_back('"');
  return out;
}

static std::optional<std::string> JsonGetString(const std::string& json, const std::string& key) {
  std::string needle = "\"" + key + "\"";
  size_t pos = 0;
  while ((pos = json.find(needle, pos)) != std::string::npos) {
    size_t i = pos + needle.size();
    while (i < json.size() && std::isspace((unsigned char)json[i])) ++i;
    if (i < json.size() && json[i] == ':') {
      ++i;
      while (i < json.size() && std::isspace((unsigned char)json[i])) ++i;
      if (i < json.size() && json[i] == '"') {
        ++i;
        std::string val;
        while (i < json.size()) {
          char c = json[i++];
          if (c == '"') return val;
          if (c == '\\' && i < json.size()) {
            char e = json[i++];
            switch (e) {
              case '"': val.push_back('"'); break;
              case '\\': val.push_back('\\'); break;
              case '/': val.push_back('/'); break;
              case 'b': val.push_back('\b'); break;
              case 'f': val.push_back('\f'); break;
              case 'n': val.push_back('\n'); break;
              case 'r': val.push_back('\r'); break;
              case 't': val.push_back('\t'); break;
              case 'u':
                if (i + 4 <= json.size()) {
                  unsigned int cp = 0;
                  std::sscanf(json.substr(i, 4).c_str(), "%4x", &cp);
                  i += 4;
                  if (cp < 0x80) {
                    val.push_back((char)cp);
                  } else {
                    wchar_t wc = (wchar_t)cp;
                    val += WideToUtf8(std::wstring(1, wc));
                  }
                }
                break;
              default: val.push_back(e); break;
            }
          } else {
            val.push_back(c);
          }
        }
        return std::nullopt;
      }
      return std::nullopt;
    }
    pos += needle.size();
  }
  return std::nullopt;
}

static std::optional<int> JsonGetInt(const std::string& json, const std::string& key) {
  std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return std::nullopt;
  size_t i = pos + needle.size();
  while (i < json.size() && std::isspace((unsigned char)json[i])) ++i;
  if (i >= json.size() || json[i] != ':') return std::nullopt;
  ++i;
  while (i < json.size() && std::isspace((unsigned char)json[i])) ++i;
  if (i >= json.size() || (!std::isdigit((unsigned char)json[i]) && json[i] != '-'))
    return std::nullopt;
  return std::atoi(json.c_str() + i);
}

// --- Crypto: Random key, UUID, HMAC-SHA256 ---
static std::string ToHex(const unsigned char* data, size_t len) {
  static const char* kHex = "0123456789abcdef";
  std::string out;
  out.reserve(len * 2);
  for (size_t i = 0; i < len; ++i) {
    out.push_back(kHex[(data[i] >> 4) & 0xF]);
    out.push_back(kHex[data[i] & 0xF]);
  }
  return out;
}

static std::vector<unsigned char> RandomBytes(size_t n) {
  std::vector<unsigned char> buf(n);
  BCryptGenRandom(nullptr, buf.data(), (ULONG)buf.size(), BCRYPT_USE_SYSTEM_PREFERRED_RNG);
  return buf;
}

static std::string HmacSha256Hex(const std::vector<unsigned char>& key, const std::string& msg) {
  BCRYPT_ALG_HANDLE alg = nullptr;
  BCRYPT_HASH_HANDLE hash = nullptr;
  unsigned char digest[32] = {};
  if (BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, nullptr,
                                  BCRYPT_ALG_HANDLE_HMAC_FLAG) == 0) {
    if (BCryptCreateHash(alg, &hash, nullptr, 0, (PUCHAR)key.data(), (ULONG)key.size(), 0) == 0) {
      BCryptHashData(hash, (PUCHAR)msg.data(), (ULONG)msg.size(), 0);
      BCryptFinishHash(hash, digest, sizeof(digest), 0);
      BCryptDestroyHash(hash);
    }
    BCryptCloseAlgorithmProvider(alg, 0);
  }
  return ToHex(digest, sizeof(digest));
}

static std::string NewUuid() {
  UUID u{};
  UuidCreate(&u);
  RPC_CSTR str = nullptr;
  UuidToStringA(&u, &str);
  std::string res = str ? reinterpret_cast<const char*>(str) : "";
  if (str) RpcStringFreeA(&str);
  std::transform(res.begin(), res.end(), res.begin(),
                 [](unsigned char c) { return (char)std::tolower(c); });
  return res;
}

static bool IsUuid(const std::string& s) {
  if (s.size() != 36) return false;
  for (size_t i = 0; i < 36; ++i) {
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (s[i] != '-') return false;
    } else if (!std::isxdigit((unsigned char)s[i])) {
      return false;
    }
  }
  return true;
}

// --- Filesystem & Path helpers ---
static std::wstring ExeDir() {
  wchar_t buf[32768] = {};
  DWORD len = GetModuleFileNameW(nullptr, buf, 32767);
  std::wstring p(buf, len);
  size_t slash = p.find_last_of(L"\\/");
  return slash == std::wstring::npos ? p : p.substr(0, slash);
}

static bool FileExists(const std::wstring& path) {
  DWORD attr = GetFileAttributesW(path.c_str());
  return attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY);
}

static std::wstring NormalizeDir(const std::wstring& path) {
  CreateDirectoryW(path.c_str(), nullptr);
  HANDLE h = CreateFileW(path.c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                         nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
  if (h == INVALID_HANDLE_VALUE) return path;
  wchar_t buf[32768] = {};
  DWORD n = GetFinalPathNameByHandleW(h, buf, 32767, FILE_NAME_NORMALIZED);
  CloseHandle(h);
  if (n == 0 || n >= 32767) return path;
  std::wstring out(buf, n);
  if (out.rfind(L"\\\\?\\", 0) == 0) out.erase(0, 4);
  return out;
}

static std::wstring LocalAppDataDir() {
  PWSTR p = nullptr;
  std::wstring base;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &p)) && p) {
    base = p;
    CoTaskMemFree(p);
  } else {
    wchar_t buf[4096] = {};
    DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", buf, 4095);
    base.assign(buf, n);
  }
  return NormalizeDir(base + L"\\DualLeaf");
}

static std::wstring ReadRegString(const wchar_t* name) {
  HKEY hKey = nullptr;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, kRegPath, 0, KEY_READ, &hKey) != ERROR_SUCCESS) return {};
  wchar_t buf[4096] = {};
  DWORD size = sizeof(buf);
  DWORD type = 0;
  std::wstring val;
  if (RegQueryValueExW(hKey, name, nullptr, &type, (LPBYTE)buf, &size) == ERROR_SUCCESS &&
      type == REG_SZ) {
    val = buf;
  }
  RegCloseKey(hKey);
  return val;
}

static void WriteRegString(const wchar_t* name, const std::wstring& val) {
  HKEY hKey = nullptr;
  if (RegCreateKeyExW(HKEY_CURRENT_USER, kRegPath, 0, nullptr, 0, KEY_WRITE, nullptr, &hKey,
                      nullptr) == ERROR_SUCCESS) {
    RegSetValueExW(hKey, name, 0, REG_SZ, (const BYTE*)val.c_str(),
                   (DWORD)((val.size() + 1) * sizeof(wchar_t)));
    RegCloseKey(hKey);
  }
}

// --- Node.js discovery & verification ---
static bool VerifyNodeExe(const std::wstring& nodePath) {
  if (nodePath.empty() || !FileExists(nodePath)) return false;
  SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
  HANDLE outRead = nullptr, outWrite = nullptr;
  if (!CreatePipe(&outRead, &outWrite, &sa, 0)) return false;
  SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);

  std::wstring cmd = L"\"" + nodePath + L"\" -p \"process.versions.node.split('.')[0]\"";
  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
  si.wShowWindow = SW_HIDE;
  si.hStdOutput = outWrite;
  si.hStdError = outWrite;

  PROCESS_INFORMATION pi{};
  std::vector<wchar_t> cmdBuf(cmd.begin(), cmd.end());
  cmdBuf.push_back(L'\0');
  BOOL ok = CreateProcessW(nodePath.c_str(), cmdBuf.data(), nullptr, nullptr, TRUE,
                           CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
  CloseHandle(outWrite);
  if (!ok) {
    CloseHandle(outRead);
    return false;
  }

  std::string output;
  DWORD waitRes = WaitForSingleObject(pi.hProcess, 4000);
  if (waitRes == WAIT_OBJECT_0) {
    char buf[128];
    DWORD rd = 0;
    while (ReadFile(outRead, buf, sizeof(buf), &rd, nullptr) && rd > 0) {
      output.append(buf, rd);
    }
  } else {
    TerminateProcess(pi.hProcess, 1);
  }
  DWORD exitCode = 1;
  GetExitCodeProcess(pi.hProcess, &exitCode);
  CloseHandle(pi.hProcess);
  CloseHandle(pi.hThread);
  CloseHandle(outRead);

  if (exitCode != 0) return false;
  int major = std::atoi(output.c_str());
  return major >= 22;
}

static void AddSubdirNodes(std::vector<std::wstring>& list, const std::wstring& root) {
  if (root.empty()) return;
  WIN32_FIND_DATAW fd{};
  HANDLE h = FindFirstFileW((root + L"\\*").c_str(), &fd);
  if (h == INVALID_HANDLE_VALUE) return;
  std::vector<std::wstring> subdirs;
  do {
    if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && wcscmp(fd.cFileName, L".") != 0 &&
        wcscmp(fd.cFileName, L"..") != 0) {
      subdirs.push_back(fd.cFileName);
    }
  } while (FindNextFileW(h, &fd));
  FindClose(h);
  std::sort(subdirs.begin(), subdirs.end(), std::greater<std::wstring>());
  for (const auto& d : subdirs) {
    list.push_back(root + L"\\" + d + L"\\node.exe");
  }
}

static std::wstring EnvVar(const wchar_t* name) {
  DWORD n = GetEnvironmentVariableW(name, nullptr, 0);
  if (n == 0) return {};
  std::wstring s(n, L'\0');
  DWORD got = GetEnvironmentVariableW(name, s.data(), n);
  s.resize(got);
  return s;
}

static std::wstring FindNodeExe() {
  std::vector<std::wstring> candidates;
  if (auto saved = ReadRegString(L"VerifiedNode"); !saved.empty()) candidates.push_back(saved);

  // PATH search
  std::wstring pathEnv = EnvVar(L"PATH");
  size_t start = 0;
  while (start < pathEnv.size()) {
    size_t semi = pathEnv.find(L';', start);
    std::wstring dir =
        semi == std::wstring::npos ? pathEnv.substr(start) : pathEnv.substr(start, semi - start);
    if (!dir.empty()) {
      if (dir.back() == L'\\') dir.pop_back();
      candidates.push_back(dir + L"\\node.exe");
    }
    if (semi == std::wstring::npos) break;
    start = semi + 1;
  }

  // Standard Windows Node.js locations
  auto pf = EnvVar(L"ProgramFiles");
  auto lad = EnvVar(L"LOCALAPPDATA");
  auto ad = EnvVar(L"APPDATA");
  auto home = EnvVar(L"USERPROFILE");
  auto nvmSym = EnvVar(L"NVM_SYMLINK");

  if (!pf.empty()) candidates.push_back(pf + L"\\nodejs\\node.exe");
  if (!lad.empty()) candidates.push_back(lad + L"\\Programs\\nodejs\\node.exe");
  if (!nvmSym.empty()) candidates.push_back(nvmSym + L"\\node.exe");
  if (!home.empty()) {
    candidates.push_back(home + L"\\scoop\\apps\\nodejs\\current\\node.exe");
    candidates.push_back(home + L"\\scoop\\apps\\nodejs-lts\\current\\node.exe");
  }
  if (!ad.empty()) AddSubdirNodes(candidates, ad + L"\\nvm");
  if (!lad.empty()) AddSubdirNodes(candidates, lad + L"\\Volta\\tools\\image\\node");
  if (!home.empty()) AddSubdirNodes(candidates, home + L"\\.nvm\\versions\\node");

  for (const auto& c : candidates) {
    if (VerifyNodeExe(c)) {
      WriteRegString(L"VerifiedNode", c);
      return c;
    }
  }
  return {};
}

// --- Native File / Folder Dialogs ---
static std::wstring PickFolderDialog(HWND owner, const wchar_t* title) {
  ComPtr<IFileOpenDialog> dlg;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&dlg))))
    return {};
  DWORD opts = 0;
  dlg->GetOptions(&opts);
  dlg->SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
  dlg->SetTitle(title);
  if (FAILED(dlg->Show(owner))) return {};
  ComPtr<IShellItem> item;
  if (FAILED(dlg->GetResult(&item))) return {};
  PWSTR path = nullptr;
  std::wstring res;
  if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &path)) && path) {
    res = path;
    CoTaskMemFree(path);
  }
  return res;
}

static std::wstring PickFileDialog(HWND owner, const wchar_t* title, const wchar_t* filterName,
                                   const wchar_t* filterSpec) {
  ComPtr<IFileOpenDialog> dlg;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&dlg))))
    return {};
  COMDLG_FILTERSPEC spec{filterName, filterSpec};
  dlg->SetFileTypes(1, &spec);
  dlg->SetTitle(title);
  if (FAILED(dlg->Show(owner))) return {};
  ComPtr<IShellItem> item;
  if (FAILED(dlg->GetResult(&item))) return {};
  PWSTR path = nullptr;
  std::wstring res;
  if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &path)) && path) {
    res = path;
    CoTaskMemFree(path);
  }
  return res;
}

static std::wstring SaveFileDialog(HWND owner, const std::wstring& defaultName) {
  ComPtr<IFileSaveDialog> dlg;
  if (FAILED(CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&dlg))))
    return {};
  dlg->SetFileName(defaultName.c_str());
  dlg->SetTitle(L"另存导出文稿");
  if (FAILED(dlg->Show(owner))) return {};
  ComPtr<IShellItem> item;
  if (FAILED(dlg->GetResult(&item))) return {};
  PWSTR path = nullptr;
  std::wstring res;
  if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &path)) && path) {
    res = path;
    CoTaskMemFree(path);
  }
  return res;
}

// --- Node Backend Process ---
class Backend {
 public:
  std::vector<unsigned char> secret;
  int port = 0;

  bool Alive() const { return proc_ && WaitForSingleObject(proc_, 0) == WAIT_TIMEOUT; }
  Backend() : secret(RandomBytes(32)) {}
  ~Backend() { Stop(); }

  std::string Origin() const { return "http://127.0.0.1:" + std::to_string(port); }

  std::string Proof(const std::string& msg) const { return HmacSha256Hex(secret, msg); }

  bool Start(const std::wstring& nodeExe, const std::wstring& resourcesDir,
             const std::wstring& dataDir, const std::wstring& cacheDir) {
    SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
    HANDLE inRead = nullptr, inWrite = nullptr;
    HANDLE outRead = nullptr, outWrite = nullptr;
    if (!CreatePipe(&inRead, &inWrite, &sa, 0)) return false;
    if (!CreatePipe(&outRead, &outWrite, &sa, 0)) {
      CloseHandle(inRead);
      CloseHandle(inWrite);
      return false;
    }
    SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);

    // Ensure child dies with parent via Windows Job Object
    job_ = CreateJobObjectW(nullptr, nullptr);
    if (job_) {
      JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
      jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      SetInformationJobObject(job_, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
    }

    SetEnvironmentVariableW(L"PAPER_DATA_DIR", dataDir.c_str());
    SetEnvironmentVariableW(L"PAPER_CACHE_DIR", cacheDir.c_str());
    SetEnvironmentVariableW(L"PAPER_WEB_DIR", (resourcesDir + L"\\web").c_str());
    SetEnvironmentVariableW(L"PAPER_EXAMPLES_DIR", (resourcesDir + L"\\examples").c_str());

    std::wstring script = resourcesDir + L"\\server\\main.mjs";
    std::wstring cmd = L"\"" + nodeExe + L"\" \"" + script + L"\" --desktop";
    std::vector<wchar_t> cmdBuf(cmd.begin(), cmd.end());
    cmdBuf.push_back(L'\0');

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    si.hStdInput = inRead;
    si.hStdOutput = outWrite;
    si.hStdError = GetStdHandle(STD_ERROR_HANDLE);

    PROCESS_INFORMATION pi{};
    BOOL ok = CreateProcessW(nodeExe.c_str(), cmdBuf.data(), nullptr, nullptr, TRUE,
                             CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, dataDir.c_str(), &si,
                             &pi);
    CloseHandle(inRead);
    CloseHandle(outWrite);
    if (!ok) {
      CloseHandle(inWrite);
      CloseHandle(outRead);
      return false;
    }
    if (job_) AssignProcessToJobObject(job_, pi.hProcess);
    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);

    proc_ = pi.hProcess;
    inWrite_ = inWrite;
    outRead_ = outRead;

    // Handshake: send start + key
    std::string keyHex = ToHex(secret.data(), secret.size());
    std::string reply = CallRaw("{\"id\":\"1\",\"op\":\"start\",\"key\":\"" + keyHex + "\"}");
    auto p = JsonGetInt(reply, "port");
    auto pr = JsonGetString(reply, "proof");
    if (!p || *p <= 0 || !pr || *pr != Proof("ready:" + std::to_string(*p))) {
      Stop();
      return false;
    }
    port = *p;
    return true;
  }

  std::string Call(const std::string& bodyWithoutId) {
    std::lock_guard<std::mutex> lk(mu_);
    int id = ++seq_;
    std::string req = "{\"id\":\"" + std::to_string(id) + "\"," + bodyWithoutId + "}";
    return CallRawUnlocked(req);
  }

  void Stop() {
    std::lock_guard<std::mutex> lk(mu_);
    if (inWrite_) {
      std::string bye = "{\"id\":\"0\",\"op\":\"shutdown\"}\n";
      DWORD wr = 0;
      WriteFile(inWrite_, bye.data(), (DWORD)bye.size(), &wr, nullptr);
      CloseHandle(inWrite_);
      inWrite_ = nullptr;
    }
    if (proc_) {
      if (WaitForSingleObject(proc_, 7000) != WAIT_OBJECT_0) {
        TerminateProcess(proc_, 0);
      }
      CloseHandle(proc_);
      proc_ = nullptr;
    }
    if (outRead_) {
      CloseHandle(outRead_);
      outRead_ = nullptr;
    }
    if (job_) {
      CloseHandle(job_);
      job_ = nullptr;
    }
    port = 0;
  }

 private:
  std::string CallRaw(const std::string& req) {
    std::lock_guard<std::mutex> lk(mu_);
    return CallRawUnlocked(req);
  }

  std::string CallRawUnlocked(const std::string& req) {
    if (!inWrite_ || !outRead_) return {};
    std::string line = req + "\n";
    DWORD wr = 0;
    if (!WriteFile(inWrite_, line.data(), (DWORD)line.size(), &wr, nullptr)) return {};

    while (true) {
      size_t nl = readBuf_.find('\n');
      if (nl != std::string::npos) {
        std::string out = readBuf_.substr(0, nl);
        readBuf_.erase(0, nl + 1);
        return out;
      }
      char chunk[4096];
      DWORD rd = 0;
      if (!ReadFile(outRead_, chunk, sizeof(chunk), &rd, nullptr) || rd == 0) return {};
      readBuf_.append(chunk, rd);
      if (readBuf_.size() > 131072) return {};
    }
  }

  std::mutex mu_;
  HANDLE proc_ = nullptr;
  HANDLE job_ = nullptr;
  HANDLE inWrite_ = nullptr;
  HANDLE outRead_ = nullptr;
  std::string readBuf_;
  int seq_ = 1;
};

// --- Global App State ---
struct AppState {
  HWND hwnd = nullptr;
  Backend backend;
  ComPtr<ICoreWebView2Environment> env;
  ComPtr<ICoreWebView2Controller> controller;
  ComPtr<ICoreWebView2> webview;
  std::string challenge;
  bool verified = false;
  bool sessionClaimed = false;
};

static AppState g_app;

static void PostBridgeReply(const std::string& id, const std::string& detail) {
  if (!g_app.webview) return;
  std::string json = "{\"id\":" + JsonEscape(id) + ",\"detail\":" + JsonEscape(detail) + "}";
  std::wstring wjson = Utf8ToWide(json);
  g_app.webview->PostWebMessageAsJson(wjson.c_str());
}

static bool IsSafeHttpsUrl(const std::string& u) {
  if (u.size() < 10 || u.size() >= 2048) return false;
  if (u.rfind("https://", 0) != 0) return false;
  size_t hostStart = 8;
  size_t hostEnd = u.find_first_of("/?#", hostStart);
  std::string auth = hostEnd == std::string::npos ? u.substr(hostStart)
                                                  : u.substr(hostStart, hostEnd - hostStart);
  if (auth.empty() || auth.find('@') != std::string::npos) return false;
  for (unsigned char c : u) {
    if (c <= 0x20 || c == '"' || c == '<' || c == '>') return false;
  }
  return true;
}

static void HandleWebMessage(const std::string& raw) {
  auto idOpt = JsonGetString(raw, "id");
  auto opOpt = JsonGetString(raw, "op");
  if (!idOpt || !opOpt || !IsUuid(*idOpt)) return;
  const std::string& id = *idOpt;
  const std::string& op = *opOpt;

  if (!g_app.verified || !g_app.backend.Alive()) {
    PostBridgeReply(id, "!error");
    return;
  }

  if (op == "session") {
    if (g_app.sessionClaimed) {
      PostBridgeReply(id, "!error");
      return;
    }
    g_app.sessionClaimed = true;
    std::string reply = g_app.backend.Call("\"op\":\"mint\"");
    auto val = JsonGetString(reply, "value");
    PostBridgeReply(id, val ? *val : "!error");
    return;
  }

  if (op == "pick") {
    auto scope = JsonGetString(raw, "scope");
    if (!scope || (*scope != "project" && *scope != "skills" && *scope != "materials")) {
      PostBridgeReply(id, "!error");
      return;
    }
    const wchar_t* title = L"选择论文目录";
    if (*scope == "skills") title = L"选择 Skill 目录";
    if (*scope == "materials") title = L"选择实验材料目录";
    std::wstring chosen = PickFolderDialog(g_app.hwnd, title);
    if (chosen.empty()) {
      PostBridgeReply(id, "");
      return;
    }
    std::string reply = g_app.backend.Call("\"op\":\"choose\",\"scope\":" + JsonEscape(*scope) +
                                           ",\"path\":" + JsonEscape(WideToUtf8(chosen)));
    auto val = JsonGetString(reply, "value");
    PostBridgeReply(id, val ? *val : "!error");
    return;
  }

  if (op == "reveal") {
    auto proj = JsonGetString(raw, "project");
    if (!proj || !IsUuid(*proj)) {
      PostBridgeReply(id, "!error");
      return;
    }
    std::string reply = g_app.backend.Call("\"op\":\"reveal\",\"project\":" + JsonEscape(*proj));
    auto dir = JsonGetString(reply, "value");
    if (!dir || dir->empty()) {
      PostBridgeReply(id, "!error");
      return;
    }
    ShellExecuteW(g_app.hwnd, L"open", Utf8ToWide(*dir).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    PostBridgeReply(id, "ok");
    return;
  }

  if (op == "export") {
    auto proj = JsonGetString(raw, "project");
    if (!proj || !IsUuid(*proj)) {
      PostBridgeReply(id, "!error");
      return;
    }
    std::string probe = g_app.backend.Call("\"op\":\"export\",\"project\":" + JsonEscape(*proj));
    auto defName = JsonGetString(probe, "value");
    if (!defName || defName->empty()) {
      PostBridgeReply(id, "!error");
      return;
    }
    std::wstring dest = SaveFileDialog(g_app.hwnd, Utf8ToWide(*defName));
    if (dest.empty()) {
      PostBridgeReply(id, "");
      return;
    }
    std::string reply = g_app.backend.Call("\"op\":\"export\",\"project\":" + JsonEscape(*proj) +
                                           ",\"path\":" + JsonEscape(WideToUtf8(dest)));
    auto done = JsonGetString(reply, "value");
    PostBridgeReply(id, done ? *done : "!error");
    return;
  }

  if (op == "https") {
    auto url = JsonGetString(raw, "url");
    if (!url || !IsSafeHttpsUrl(*url)) {
      PostBridgeReply(id, "!error");
      return;
    }
    ShellExecuteW(g_app.hwnd, L"open", Utf8ToWide(*url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    PostBridgeReply(id, "ok");
    return;
  }

  PostBridgeReply(id, "!error");
}

static void NavigateToStudio() {
  if (!g_app.webview || !g_app.env || g_app.backend.port <= 0) return;
  g_app.challenge = NewUuid();
  g_app.verified = false;
  g_app.sessionClaimed = false;

  std::wstring url = Utf8ToWide(g_app.backend.Origin() + "/");
  std::wstring headers = L"X-Paper-Navigation: " + Utf8ToWide(g_app.challenge) + L"\r\n";

  ComPtr<ICoreWebView2Environment2> env2;
  ComPtr<ICoreWebView2_2> wv2;
  if (SUCCEEDED(g_app.env.As(&env2)) && SUCCEEDED(g_app.webview.As(&wv2))) {
    ComPtr<ICoreWebView2WebResourceRequest> req;
    if (SUCCEEDED(env2->CreateWebResourceRequest(url.c_str(), L"GET", nullptr, headers.c_str(),
                                                 &req))) {
      wv2->NavigateWithWebResourceRequest(req.Get());
      return;
    }
  }
  MessageBoxW(g_app.hwnd, L"当前 WebView2 版本过旧，请更新 Microsoft Edge WebView2 Runtime。",
              L"DualLeaf", MB_ICONERROR);
}

static void InitWebView(HWND hwnd, const std::wstring& userDataDir) {
  const HRESULT result = CreateCoreWebView2EnvironmentWithOptions(
      nullptr, userDataDir.c_str(), nullptr,
      Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
          [hwnd](HRESULT res, ICoreWebView2Environment* env) -> HRESULT {
            if (FAILED(res) || !env) {
              int ans = MessageBoxW(
                  hwnd,
                  L"未检测到 Microsoft Edge WebView2 Runtime。\n是否前往微软官网下载安装？",
                  L"DualLeaf", MB_YESNO | MB_ICONWARNING);
              if (ans == IDYES) {
                ShellExecuteW(
                    hwnd, L"open",
                    L"https://developer.microsoft.com/en-us/microsoft-edge/webview2/", nullptr,
                    nullptr, SW_SHOWNORMAL);
              }
              PostQuitMessage(1);
              return res;
            }
            g_app.env = env;
            return env->CreateCoreWebView2Controller(
                hwnd,
                Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                    [hwnd](HRESULT res2, ICoreWebView2Controller* ctrl) -> HRESULT {
                      if (FAILED(res2) || !ctrl) {
                        PostQuitMessage(1);
                        return res2;
                      }
                      g_app.controller = ctrl;
                      ctrl->get_CoreWebView2(&g_app.webview);

                      RECT rc{};
                      GetClientRect(hwnd, &rc);
                      ctrl->put_Bounds(rc);

                      ComPtr<ICoreWebView2Settings> settings;
                      if (SUCCEEDED(g_app.webview->get_Settings(&settings))) {
                        settings->put_IsScriptEnabled(TRUE);
                        settings->put_IsWebMessageEnabled(TRUE);
                        settings->put_AreHostObjectsAllowed(FALSE);
                        settings->put_AreDefaultScriptDialogsEnabled(TRUE);
                        bool devTools = !EnvVar(L"DUALLEAF_DEVTOOLS").empty();
                        settings->put_AreDevToolsEnabled(devTools ? TRUE : FALSE);
                      }

                      // Inject narrow event bridge matching apps/web/src/native.ts
                      const wchar_t* bridgeScript =
                          L"(function(){"
                          L"const pending=new Map();"
                          L"window.chrome.webview.addEventListener('message',e=>{"
                          L"const m=e.data;if(!m||typeof m.id!=='string')return;"
                          L"const fn=pending.get(m.id);if(fn){pending.delete(m.id);fn(m.detail);}"
                          L"});"
                          L"document.addEventListener('paper-request',event=>{"
                          L"if(typeof event.detail!=='string'||event.detail.length>4096)return;"
                          L"try{const req=JSON.parse(event.detail);"
                          L"if(!req||!/^[0-9a-f-]{36}$/i.test(req.id))return;"
                          L"pending.set(req.id,detail=>{"
                          L"document.dispatchEvent(new CustomEvent('paper-response-'+req.id,{detail}));"
                          L"});"
                          L"window.chrome.webview.postMessage(req);"
                          L"}catch{}"
                          L"});"
                          L"})();";
                      g_app.webview->AddScriptToExecuteOnDocumentCreated(bridgeScript, nullptr);

                      // Restrict top-level navigation strictly to local origin root
                      g_app.webview->add_NavigationStarting(
                          Callback<ICoreWebView2NavigationStartingEventHandler>(
                              [](ICoreWebView2*,
                                 ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                                LPWSTR uri = nullptr;
                                args->get_Uri(&uri);
                                std::string u = uri ? WideToUtf8(uri) : "";
                                if (uri) CoTaskMemFree(uri);
                                std::string expected = g_app.backend.Origin() + "/";
                                if (u != expected) {
                                  args->put_Cancel(TRUE);
                                }
                                return S_OK;
                              })
                              .Get(),
                          nullptr);

                      // Block popups
                      g_app.webview->add_NewWindowRequested(
                          Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                              [](ICoreWebView2*,
                                 ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                                args->put_Handled(TRUE);
                                return S_OK;
                              })
                              .Get(),
                          nullptr);

                      // Verify X-Paper-Proof on main document response
                      ComPtr<ICoreWebView2_2> wv2;
                      if (SUCCEEDED(g_app.webview.As(&wv2))) {
                        wv2->add_WebResourceResponseReceived(
                            Callback<ICoreWebView2WebResourceResponseReceivedEventHandler>(
                                [](ICoreWebView2*,
                                   ICoreWebView2WebResourceResponseReceivedEventArgs* args)
                                    -> HRESULT {
                                  ComPtr<ICoreWebView2WebResourceRequest> req;
                                  ComPtr<ICoreWebView2WebResourceResponseView> resp;
                                  if (FAILED(args->get_Request(&req)) ||
                                      FAILED(args->get_Response(&resp)))
                                    return S_OK;
                                  LPWSTR uri = nullptr;
                                  req->get_Uri(&uri);
                                  std::string u = uri ? WideToUtf8(uri) : "";
                                  if (uri) CoTaskMemFree(uri);
                                  if (u != g_app.backend.Origin() + "/") return S_OK;

                                  ComPtr<ICoreWebView2HttpResponseHeaders> headers;
                                  if (SUCCEEDED(resp->get_Headers(&headers))) {
                                    LPWSTR proof = nullptr;
                                    if (SUCCEEDED(headers->GetHeader(L"X-Paper-Proof", &proof)) &&
                                        proof) {
                                      std::string got = WideToUtf8(proof);
                                      CoTaskMemFree(proof);
                                      if (!g_app.challenge.empty() &&
                                          got == g_app.backend.Proof("page:" + g_app.challenge)) {
                                        g_app.verified = true;
                                      }
                                    }
                                  }
                                  return S_OK;
                                })
                                .Get(),
                            nullptr);
                      }

                      // Handle narrow bridge messages from verified main frame
                      g_app.webview->add_WebMessageReceived(
                          Callback<ICoreWebView2WebMessageReceivedEventHandler>(
                              [](ICoreWebView2*,
                                 ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
                                LPWSTR src = nullptr;
                                args->get_Source(&src);
                                std::string s = src ? WideToUtf8(src) : "";
                                if (src) CoTaskMemFree(src);
                                if (s != g_app.backend.Origin() + "/") return S_OK;

                                LPWSTR json = nullptr;
                                if (SUCCEEDED(args->get_WebMessageAsJson(&json)) && json) {
                                  std::string raw = WideToUtf8(json);
                                  CoTaskMemFree(json);
                                  HandleWebMessage(raw);
                                }
                                return S_OK;
                              })
                              .Get(),
                          nullptr);

                      NavigateToStudio();
                      return S_OK;
                    })
                    .Get());
          })
          .Get());
  if (FAILED(result)) {
    if (MessageBoxW(hwnd, L"无法启动 WebView2，请安装或修复 Microsoft Edge WebView2 Runtime。\n打开微软下载页？",
                    L"DualLeaf", MB_YESNO | MB_ICONWARNING) == IDYES)
      ShellExecuteW(hwnd,L"open",L"https://developer.microsoft.com/en-us/microsoft-edge/webview2/",nullptr,nullptr,SW_SHOWNORMAL);
    PostQuitMessage(1);
  }
}

static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  switch (msg) {
    case WM_SIZE:
      if (g_app.controller) {
        RECT rc{};
        GetClientRect(hwnd, &rc);
        g_app.controller->put_Bounds(rc);
      }
      return 0;
    case WM_GETMINMAXINFO: {
      auto* mmi = reinterpret_cast<MINMAXINFO*>(lp);
      mmi->ptMinTrackSize.x = 960;
      mmi->ptMinTrackSize.y = 600;
      return 0;
    }
    case WM_TIMER:
      if (wp == 1 && !g_app.backend.Alive()) {
        KillTimer(hwnd, 1);
        g_app.verified = false;
        if (g_app.controller) g_app.controller->Close();
        MessageBoxW(hwnd, L"本地服务已关闭，请重新启动 DualLeaf。", L"DualLeaf", MB_ICONERROR);
        DestroyWindow(hwnd);
      }
      return 0;
    case WM_CLOSE:
      KillTimer(hwnd, 1);
      g_app.verified = false;
      if (g_app.controller) g_app.controller->Close();
      g_app.backend.Stop();
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wp, lp);
  }
}

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE, PWSTR, int nCmdShow) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  // Single instance guard
  HANDLE mutex = CreateMutexW(nullptr, TRUE, kMutexName);
  if (mutex && GetLastError() == ERROR_ALREADY_EXISTS) {
    if (HWND existing = FindWindowW(kWindowClass, nullptr)) {
      ShowWindow(existing, SW_RESTORE);
      SetForegroundWindow(existing);
    }
    CloseHandle(mutex);
    CoUninitialize();
    return 0;
  }

  // Locate Node.js 22+
  SetEnvironmentVariableW(L"NODE_OPTIONS", nullptr);
  SetEnvironmentVariableW(L"NODE_PATH", nullptr);
  std::wstring nodeExe = ExeDir() + L"\\node.exe";
  if (!FileExists(nodeExe)) nodeExe = FindNodeExe();
  while (nodeExe.empty()) {
    int ans = MessageBoxW(
        nullptr,
        L"未找到 Node.js (需要 v22.14+，推荐 v24)。\n\n"
        L"· 点击「是」手动选择本机 node.exe\n"
        L"· 点击「否」打开 Node.js 官网下载安装\n"
        L"· 点击「取消」退出",
        L"DualLeaf", MB_YESNOCANCEL | MB_ICONINFORMATION);
    if (ans == IDYES) {
      std::wstring picked = PickFileDialog(nullptr, L"选择 node.exe", L"Node.js", L"node.exe");
      if (VerifyNodeExe(picked)) {
        WriteRegString(L"VerifiedNode", picked);
        nodeExe = picked;
      } else if (!picked.empty()) {
        MessageBoxW(nullptr, L"所选文件不是有效的 Node.js v22+ 可执行程序。", L"DualLeaf",
                    MB_ICONWARNING);
      }
    } else if (ans == IDNO) {
      ShellExecuteW(nullptr, L"open", L"https://nodejs.org/", nullptr, nullptr, SW_SHOWNORMAL);
      if (mutex) CloseHandle(mutex);
      CoUninitialize();
      return 0;
    } else {
      if (mutex) CloseHandle(mutex);
      CoUninitialize();
      return 0;
    }
  }

  std::wstring resourcesDir = NormalizeDir(ExeDir() + L"\\resources");
  std::wstring dataDir = LocalAppDataDir();
  std::wstring cacheDir = NormalizeDir(dataDir + L"\\Cache");
  std::wstring webViewDir = NormalizeDir(dataDir + L"\\WebView2");

  if (!g_app.backend.Start(nodeExe, resourcesDir, dataDir, cacheDir)) {
    MessageBoxW(nullptr, L"DualLeaf 本地服务启动失败，请确认 Node.js v22+ 与安装文件完整。",
                L"DualLeaf", MB_ICONERROR);
    if (mutex) CloseHandle(mutex);
    CoUninitialize();
    return 1;
  }

  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = WndProc;
  wc.hInstance = hInst;
  wc.hIcon = LoadIconW(hInst, MAKEINTRESOURCEW(1));
  wc.hIconSm = LoadIconW(hInst, MAKEINTRESOURCEW(1));
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hbrBackground = CreateSolidBrush(RGB(250, 249, 246));
  wc.lpszClassName = kWindowClass;
  RegisterClassExW(&wc);

  int screenW = GetSystemMetrics(SM_CXSCREEN);
  int screenH = GetSystemMetrics(SM_CYSCREEN);
  int w = std::min(1440, screenW - 60);
  int h = std::min(920, screenH - 80);
  int x = std::max(0, (screenW - w) / 2);
  int y = std::max(0, (screenH - h) / 2);

  HWND hwnd = CreateWindowExW(0, kWindowClass, L"DualLeaf", WS_OVERLAPPEDWINDOW, x, y, w, h,
                              nullptr, nullptr, hInst, nullptr);
  g_app.hwnd = hwnd;
  ShowWindow(hwnd, nCmdShow);
  UpdateWindow(hwnd);

  SetTimer(hwnd, 1, 500, nullptr);
  InitWebView(hwnd, webViewDir);

  MSG msg{};
  while (GetMessageW(&msg, nullptr, 0, 0)) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  g_app.backend.Stop();
  if (mutex) CloseHandle(mutex);
  CoUninitialize();
  return (int)msg.wParam;
}
