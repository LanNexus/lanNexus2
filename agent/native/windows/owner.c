#define _WIN32_WINNT 0x0601
#include <windows.h>
#include <aclapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

/* The only Job handle stays in this supervisor. No child inherits it. */
static HANDLE job;
static DWORD WINAPI ownership(LPVOID unused) {
  char byte; DWORD got;
  (void)unused;
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), &byte, 1, &got, NULL) && got) {}
  TerminateJobObject(job, 1);
  return 0;
}
static int safePath(const wchar_t *path) {
  wchar_t check[32768]; size_t n;
  if (wcslen(path) >= 32768 || wcslen(path) < 3 || path[1] != L':' || path[2] != L'\\') return 0;
  wcscpy_s(check, 32768, path);
  for (n = wcslen(check); n > 3; n--) {
    if (check[n] == L'\\' || check[n] == 0) {
      wchar_t saved = check[n]; DWORD attributes;
      check[n] = 0; attributes = GetFileAttributesW(check); check[n] = saved;
      if (attributes == INVALID_FILE_ATTRIBUTES) {
        DWORD error = GetLastError();
        if (error != ERROR_FILE_NOT_FOUND && error != ERROR_PATH_NOT_FOUND) return 0;
      } else if (attributes & FILE_ATTRIBUTE_REPARSE_POINT) return 0;
    }
  }
  return 1;
}
static int protect(const wchar_t *path) {
  HANDLE token; DWORD size = 0; TOKEN_USER *user; PACL acl = NULL;
  EXPLICIT_ACCESSW access; DWORD result;
  if (!safePath(path)) return 1;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 1;
  GetTokenInformation(token, TokenUser, NULL, 0, &size);
  user = (TOKEN_USER *)malloc(size);
  if (!user || !GetTokenInformation(token, TokenUser, user, size, &size)) { CloseHandle(token); free(user); return 1; }
  ZeroMemory(&access, sizeof(access));
  access.grfAccessPermissions = FILE_ALL_ACCESS;
  access.grfAccessMode = SET_ACCESS;
  access.grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
  access.Trustee.TrusteeForm = TRUSTEE_IS_SID;
  access.Trustee.TrusteeType = TRUSTEE_IS_USER;
  access.Trustee.ptstrName = (LPWSTR)user->User.Sid;
  result = SetEntriesInAclW(1, &access, NULL, &acl);
  if (result == ERROR_SUCCESS) result = SetNamedSecurityInfoW((LPWSTR)path, SE_FILE_OBJECT,
    DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, NULL, NULL, acl, NULL);
  if (acl) LocalFree(acl);
  free(user); CloseHandle(token);
  return result == ERROR_SUCCESS ? 0 : 1;
}
static int quote(wchar_t *out, size_t cap, const wchar_t *arg) {
  size_t n = wcslen(out), slashes = 0;
  if (n + 3 >= cap) return 0;
  out[n++] = L'"';
  for (;;) {
    wchar_t c = *arg++;
    if (c == L'\\') { slashes++; continue; }
    if (c == L'"' || !c) slashes *= 2;
    if (n + slashes + 3 >= cap) return 0;
    while (slashes) { out[n++] = L'\\'; slashes--; }
    if (!c) break;
    if (c == L'"') out[n++] = L'\\';
    out[n++] = c;
  }
  out[n++] = L'"'; out[n++] = L' '; out[n] = 0; return 1;
}
int wmain(int argc, wchar_t **argv) {
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
  SECURITY_ATTRIBUTES sa = { sizeof(sa), NULL, TRUE };
  STARTUPINFOEXW si; PROCESS_INFORMATION pi;
  HANDLE inputRead = NULL, inputWrite = NULL, handles[3], thread;
  SIZE_T bytes = 0; wchar_t command[32768] = L"";
  char byte = 0; DWORD got = 0, written, start; int i;
  if (argc == 3 && !wcscmp(argv[1], L"--protect")) return protect(argv[2]);
  if (argc == 3 && !wcscmp(argv[1], L"--check-path")) return safePath(argv[2]) ? 0 : 1;
  job = CreateJobObjectW(NULL, NULL);
  if (!job) return 125;
  ZeroMemory(&limits, sizeof(limits));
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) return 125;
  if (argc == 2 && !wcscmp(argv[1], L"--probe")) { CloseHandle(job); return 0; }
  if (argc != 5 || !safePath(argv[3]) || !safePath(argv[4])) return 125;
  if (!quote(command, 32768, argv[1]) || !quote(command, 32768, L"--no-env-file") || !quote(command, 32768, argv[2])) return 125;
  if (!CreatePipe(&inputRead, &inputWrite, &sa, 0) || !SetHandleInformation(inputWrite, HANDLE_FLAG_INHERIT, 0)) return 125;
  ZeroMemory(&si, sizeof(si)); ZeroMemory(&pi, sizeof(pi));
  si.StartupInfo.cb = sizeof(si); si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  si.StartupInfo.hStdInput = inputRead;
  handles[0] = inputRead;
  for (i = 1; i < 3; i++) if (!DuplicateHandle(GetCurrentProcess(), GetStdHandle(i == 1 ? STD_OUTPUT_HANDLE : STD_ERROR_HANDLE), GetCurrentProcess(), &handles[i], 0, TRUE, DUPLICATE_SAME_ACCESS)) return 125;
  si.StartupInfo.hStdOutput = handles[1]; si.StartupInfo.hStdError = handles[2];
  InitializeProcThreadAttributeList(NULL, 1, 0, &bytes);
  si.lpAttributeList = (LPPROC_THREAD_ATTRIBUTE_LIST)malloc(bytes);
  if (!si.lpAttributeList || !InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &bytes) ||
      !UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, sizeof(handles), NULL, NULL)) return 125;
  if (!CreateProcessW(argv[1], command, NULL, NULL, TRUE, CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
      NULL, argv[3], &si.StartupInfo, &pi)) return 125;
  if (!AssignProcessToJobObject(job, pi.hProcess)) { TerminateProcess(pi.hProcess, 1); return 125; }
  for (i = 0; i < 3; i++) CloseHandle(handles[i]);
  DeleteProcThreadAttributeList(si.lpAttributeList); free(si.lpAttributeList);
  if (ResumeThread(pi.hThread) == (DWORD)-1) { TerminateJobObject(job, 1); return 125; }
  CloseHandle(pi.hThread);
  /* One bounded input line, followed by an ownership-only EOF channel. */
  for (i = 0; i < 524288; i++) {
    if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), &byte, 1, &got, NULL) || !got) break;
    if (byte == '\n') break;
    if (!WriteFile(inputWrite, &byte, 1, &written, NULL) || written != 1) break;
  }
  CloseHandle(inputWrite);
  if (i == 524288 || !got || byte != '\n') TerminateJobObject(job, 1);
  thread = CreateThread(NULL, 0, ownership, NULL, 0, NULL);
  if (!thread) TerminateJobObject(job, 1);
  WaitForSingleObject(pi.hProcess, INFINITE);
  TerminateJobObject(job, 1);
  start = GetTickCount();
  do {
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &accounting, sizeof(accounting), NULL)) return 125;
    if (!accounting.ActiveProcesses) {
      HANDLE receipt = CreateFileW(argv[4], GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH, NULL);
      if (receipt == INVALID_HANDLE_VALUE) return 125;
      if (!WriteFile(receipt, "empty", 5, &written, NULL) || written != 5 || !FlushFileBuffers(receipt)) { CloseHandle(receipt); return 125; }
      CloseHandle(receipt); CloseHandle(pi.hProcess); CloseHandle(job); return 0;
    }
    Sleep(10);
  } while (GetTickCount() - start < 5000);
  return 125;
}
