#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shobjidl_core.h>
#include <shlwapi.h>
#include <string>
#include <vector>
#include <new>

#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "shlwapi.lib")

// CLSIDs
// Root:  {C87F9C6D-5D9B-4D8B-A32F-1D7A6F5C9E02}
// Quick: {D98A0D7E-6E0C-5E9C-B430-2E8B706D0F13}
// Case:  {E09B1E8F-7F1D-6FAD-C541-3F9C817E1024}
const CLSID CLSID_KalDrishtiCommand = 
    { 0xc87f9c6d, 0x5d9b, 0x4d8b, { 0xa3, 0x2f, 0x1d, 0x7a, 0x6f, 0x5c, 0x9e, 0x2 } };

const CLSID CLSID_KalDrishtiQuick = 
    { 0xd98a0d7e, 0x6e0c, 0x5e9c, { 0xb4, 0x30, 0x2e, 0x8b, 0x70, 0x6d, 0x0f, 0x13 } };

const CLSID CLSID_KalDrishtiCase = 
    { 0xe09b1e8f, 0x7f1d, 0x6fad, { 0xc5, 0x41, 0x3f, 0x9c, 0x81, 0x7e, 0x10, 0x24 } };

static LONG g_cRef = 0;
static HINSTANCE g_hInst = NULL;

enum KalDrishtiMode {
    MODE_QUICK = 0,
    MODE_CASE = 1
};

static bool IsVideoItem(IShellItemArray *psiItemArray)
{
    if (!psiItemArray)
        return false;

    DWORD count = 0;
    if (FAILED(psiItemArray->GetCount(&count)) || count == 0)
        return false;

    IShellItem *pItem = NULL;
    if (SUCCEEDED(psiItemArray->GetItemAt(0, &pItem)))
    {
        LPWSTR pszPath = NULL;
        if (SUCCEEDED(pItem->GetDisplayName(SIGDN_FILESYSPATH, &pszPath)))
        {
            std::wstring path(pszPath);
            CoTaskMemFree(pszPath);
            pItem->Release();

            size_t dot = path.find_last_of(L".");
            if (dot != std::wstring::npos)
            {
                std::wstring ext = path.substr(dot);
                for (auto &c : ext) c = towlower(c);
                if (ext == L".mp4" || ext == L".mov" || ext == L".avi" || ext == L".mkv" ||
                    ext == L".webm" || ext == L".wmv" || ext == L".flv" || ext == L".m4v" || ext == L".3gp")
                {
                    return true;
                }
            }
            return false;
        }
        pItem->Release();
    }
    return false;
}

static void LaunchKalDrishti(const std::wstring& flag, IShellItemArray *psiItemArray)
{
    if (!psiItemArray)
        return;

    DWORD count = 0;
    if (FAILED(psiItemArray->GetCount(&count)) || count == 0)
        return;

    IShellItem *pItem = NULL;
    if (SUCCEEDED(psiItemArray->GetItemAt(0, &pItem)))
    {
        LPWSTR pszPath = NULL;
        if (SUCCEEDED(pItem->GetDisplayName(SIGDN_FILESYSPATH, &pszPath)))
        {
            std::wstring cmd = L"\"D:\\KalDrishti-Rebuild\\node_modules\\electron\\dist\\electron.exe\" \"D:\\KalDrishti-Rebuild\" " + flag + L" \"" + std::wstring(pszPath) + L"\"";

            STARTUPINFOW si = { sizeof(si) };
            PROCESS_INFORMATION pi = { 0 };

            std::wstring cmdWritable = cmd;
            if (CreateProcessW(NULL, &cmdWritable[0], NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi))
            {
                CloseHandle(pi.hProcess);
                CloseHandle(pi.hThread);
            }

            CoTaskMemFree(pszPath);
        }
        pItem->Release();
    }
}

class KalDrishtiSubCommand : public IExplorerCommand
{
public:
    KalDrishtiSubCommand(KalDrishtiMode mode) : m_cRef(1), m_mode(mode)
    {
        InterlockedIncrement(&g_cRef);
    }

    virtual ~KalDrishtiSubCommand()
    {
        InterlockedDecrement(&g_cRef);
    }

    // IUnknown
    IFACEMETHODIMP QueryInterface(REFIID riid, void **ppv)
    {
        static const QITAB qit[] = {
            QITABENT(KalDrishtiSubCommand, IExplorerCommand),
            { 0 },
        };
        return QISearch(this, qit, riid, ppv);
    }

    IFACEMETHODIMP_(ULONG) AddRef()
    {
        return InterlockedIncrement(&m_cRef);
    }

    IFACEMETHODIMP_(ULONG) Release()
    {
        LONG cRef = InterlockedDecrement(&m_cRef);
        if (cRef == 0)
            delete this;
        return cRef;
    }

    // IExplorerCommand
    IFACEMETHODIMP GetTitle(IShellItemArray *psiItemArray, LPWSTR *ppszName)
    {
        *ppszName = NULL;
        const wchar_t *szTitle = (m_mode == MODE_QUICK) ? L"Quick Analysis" : L"Forensic Case Analysis";
        return SHStrDupW(szTitle, ppszName);
    }

    IFACEMETHODIMP GetIcon(IShellItemArray *psiItemArray, LPWSTR *ppszIcon)
    {
        *ppszIcon = NULL;
        const wchar_t szIcon[] = L"D:\\KalDrishti\\assets\\brand\\extracted\\kaldrishti.ico";
        return SHStrDupW(szIcon, ppszIcon);
    }

    IFACEMETHODIMP GetToolTip(IShellItemArray *psiItemArray, LPWSTR *ppszInfo)
    {
        *ppszInfo = NULL;
        const wchar_t *szTip = (m_mode == MODE_QUICK) 
            ? L"Fast local screening for whole-image AI generation (still images only)"
            : L"Deep multi-tool forensic examination and video evidence workspace";
        return SHStrDupW(szTip, ppszInfo);
    }

    IFACEMETHODIMP GetCanonicalName(GUID *pguidCommandName)
    {
        if (m_mode == MODE_QUICK)
            *pguidCommandName = CLSID_KalDrishtiQuick;
        else
            *pguidCommandName = CLSID_KalDrishtiCase;
        return S_OK;
    }

    IFACEMETHODIMP GetState(IShellItemArray *psiItemArray, BOOL fOkToBeSlow, EXPCMDSTATE *pCmdState)
    {
        if (!pCmdState)
            return E_POINTER;

        // If this is Quick Analysis and the item is a video, hide the command completely
        if (m_mode == MODE_QUICK && IsVideoItem(psiItemArray))
        {
            *pCmdState = ECS_HIDDEN;
            return S_OK;
        }

        *pCmdState = ECS_ENABLED;
        return S_OK;
    }

    IFACEMETHODIMP Invoke(IShellItemArray *psiItemArray, IBindCtx *pbc)
    {
        std::wstring flag = (m_mode == MODE_QUICK) ? L"--quick" : L"--case";
        LaunchKalDrishti(flag, psiItemArray);
        return S_OK;
    }

    IFACEMETHODIMP GetFlags(EXPCMDFLAGS *pFlags)
    {
        *pFlags = ECF_DEFAULT;
        return S_OK;
    }

    IFACEMETHODIMP EnumSubCommands(IEnumExplorerCommand **ppEnum)
    {
        *ppEnum = NULL;
        return E_NOTIMPL;
    }

private:
    LONG m_cRef;
    KalDrishtiMode m_mode;
};

class KalDrishtiCommandEnum : public IEnumExplorerCommand
{
public:
    KalDrishtiCommandEnum(const std::vector<IExplorerCommand*>& commands, size_t index = 0)
        : m_cRef(1), m_commands(commands), m_index(index)
    {
        InterlockedIncrement(&g_cRef);
        for (size_t i = 0; i < m_commands.size(); i++)
        {
            if (m_commands[i])
                m_commands[i]->AddRef();
        }
    }

    virtual ~KalDrishtiCommandEnum()
    {
        for (size_t i = 0; i < m_commands.size(); i++)
        {
            if (m_commands[i])
                m_commands[i]->Release();
        }
        InterlockedDecrement(&g_cRef);
    }

    // IUnknown
    IFACEMETHODIMP QueryInterface(REFIID riid, void **ppv)
    {
        static const QITAB qit[] = {
            QITABENT(KalDrishtiCommandEnum, IEnumExplorerCommand),
            { 0 },
        };
        return QISearch(this, qit, riid, ppv);
    }

    IFACEMETHODIMP_(ULONG) AddRef()
    {
        return InterlockedIncrement(&m_cRef);
    }

    IFACEMETHODIMP_(ULONG) Release()
    {
        LONG cRef = InterlockedDecrement(&m_cRef);
        if (cRef == 0)
            delete this;
        return cRef;
    }

    // IEnumExplorerCommand
    IFACEMETHODIMP Next(ULONG celt, IExplorerCommand **pUICommand, ULONG *pceltFetched)
    {
        if (!pUICommand)
            return E_POINTER;

        ULONG fetched = 0;
        while (m_index < m_commands.size() && fetched < celt)
        {
            pUICommand[fetched] = m_commands[m_index];
            pUICommand[fetched]->AddRef();
            fetched++;
            m_index++;
        }

        if (pceltFetched)
            *pceltFetched = fetched;

        return (fetched == celt) ? S_OK : S_FALSE;
    }

    IFACEMETHODIMP Skip(ULONG celt)
    {
        m_index = min(m_index + celt, m_commands.size());
        return S_OK;
    }

    IFACEMETHODIMP Reset()
    {
        m_index = 0;
        return S_OK;
    }

    IFACEMETHODIMP Clone(IEnumExplorerCommand **ppenum)
    {
        if (!ppenum)
            return E_POINTER;
        *ppenum = new (std::nothrow) KalDrishtiCommandEnum(m_commands, m_index);
        return *ppenum ? S_OK : E_OUTOFMEMORY;
    }

private:
    LONG m_cRef;
    std::vector<IExplorerCommand*> m_commands;
    size_t m_index;
};

class KalDrishtiExplorerCommand : public IExplorerCommand
{
public:
    KalDrishtiExplorerCommand() : m_cRef(1)
    {
        InterlockedIncrement(&g_cRef);
    }

    virtual ~KalDrishtiExplorerCommand()
    {
        InterlockedDecrement(&g_cRef);
    }

    // IUnknown
    IFACEMETHODIMP QueryInterface(REFIID riid, void **ppv)
    {
        static const QITAB qit[] = {
            QITABENT(KalDrishtiExplorerCommand, IExplorerCommand),
            { 0 },
        };
        return QISearch(this, qit, riid, ppv);
    }

    IFACEMETHODIMP_(ULONG) AddRef()
    {
        return InterlockedIncrement(&m_cRef);
    }

    IFACEMETHODIMP_(ULONG) Release()
    {
        LONG cRef = InterlockedDecrement(&m_cRef);
        if (cRef == 0)
            delete this;
        return cRef;
    }

    // IExplorerCommand
    IFACEMETHODIMP GetTitle(IShellItemArray *psiItemArray, LPWSTR *ppszName)
    {
        *ppszName = NULL;
        const wchar_t szTitle[] = L"Analyse with KalDrishti";
        return SHStrDupW(szTitle, ppszName);
    }

    IFACEMETHODIMP GetIcon(IShellItemArray *psiItemArray, LPWSTR *ppszIcon)
    {
        *ppszIcon = NULL;
        const wchar_t szIcon[] = L"D:\\KalDrishti\\assets\\brand\\extracted\\kaldrishti.ico";
        return SHStrDupW(szIcon, ppszIcon);
    }

    IFACEMETHODIMP GetToolTip(IShellItemArray *psiItemArray, LPWSTR *ppszInfo)
    {
        *ppszInfo = NULL;
        const wchar_t szTip[] = L"Screen media authenticity with KalDrishti";
        return SHStrDupW(szTip, ppszInfo);
    }

    IFACEMETHODIMP GetCanonicalName(GUID *pguidCommandName)
    {
        *pguidCommandName = CLSID_KalDrishtiCommand;
        return S_OK;
    }

    IFACEMETHODIMP GetState(IShellItemArray *psiItemArray, BOOL fOkToBeSlow, EXPCMDSTATE *pCmdState)
    {
        *pCmdState = ECS_ENABLED;
        return S_OK;
    }

    IFACEMETHODIMP Invoke(IShellItemArray *psiItemArray, IBindCtx *pbc)
    {
        // If the selected media item is a video, launch Forensic Case Analysis. Otherwise Quick Analysis.
        if (IsVideoItem(psiItemArray))
        {
            LaunchKalDrishti(L"--case", psiItemArray);
        }
        else
        {
            LaunchKalDrishti(L"--quick", psiItemArray);
        }
        return S_OK;
    }

    IFACEMETHODIMP GetFlags(EXPCMDFLAGS *pFlags)
    {
        *pFlags = ECF_HASSUBCOMMANDS;
        return S_OK;
    }

    IFACEMETHODIMP EnumSubCommands(IEnumExplorerCommand **ppEnum)
    {
        *ppEnum = NULL;
        std::vector<IExplorerCommand*> cmds;
        cmds.push_back(new (std::nothrow) KalDrishtiSubCommand(MODE_QUICK));
        cmds.push_back(new (std::nothrow) KalDrishtiSubCommand(MODE_CASE));

        KalDrishtiCommandEnum *pEnum = new (std::nothrow) KalDrishtiCommandEnum(cmds);

        // Release the temporary references held by cmds vector (since KalDrishtiCommandEnum AddRef'd each)
        for (size_t i = 0; i < cmds.size(); i++)
        {
            if (cmds[i])
                cmds[i]->Release();
        }

        if (!pEnum)
            return E_OUTOFMEMORY;

        *ppEnum = pEnum;
        return S_OK;
    }

private:
    LONG m_cRef;
};

class KalDrishtiClassFactory : public IClassFactory
{
public:
    KalDrishtiClassFactory(REFCLSID rclsid) : m_cRef(1), m_clsid(rclsid)
    {
        InterlockedIncrement(&g_cRef);
    }

    virtual ~KalDrishtiClassFactory()
    {
        InterlockedDecrement(&g_cRef);
    }

    // IUnknown
    IFACEMETHODIMP QueryInterface(REFIID riid, void **ppv)
    {
        static const QITAB qit[] = {
            QITABENT(KalDrishtiClassFactory, IClassFactory),
            { 0 },
        };
        return QISearch(this, qit, riid, ppv);
    }

    IFACEMETHODIMP_(ULONG) AddRef()
    {
        return InterlockedIncrement(&m_cRef);
    }

    IFACEMETHODIMP_(ULONG) Release()
    {
        LONG cRef = InterlockedDecrement(&m_cRef);
        if (cRef == 0)
            delete this;
        return cRef;
    }

    // IClassFactory
    IFACEMETHODIMP CreateInstance(IUnknown *pUnkOuter, REFIID riid, void **ppv)
    {
        *ppv = NULL;
        if (pUnkOuter)
            return CLASS_E_NOAGGREGATION;

        IExplorerCommand *pCmd = NULL;
        if (IsEqualCLSID(m_clsid, CLSID_KalDrishtiCommand))
        {
            pCmd = new (std::nothrow) KalDrishtiExplorerCommand();
        }
        else if (IsEqualCLSID(m_clsid, CLSID_KalDrishtiQuick))
        {
            pCmd = new (std::nothrow) KalDrishtiSubCommand(MODE_QUICK);
        }
        else if (IsEqualCLSID(m_clsid, CLSID_KalDrishtiCase))
        {
            pCmd = new (std::nothrow) KalDrishtiSubCommand(MODE_CASE);
        }
        else
        {
            return CLASS_E_CLASSNOTAVAILABLE;
        }

        if (!pCmd)
            return E_OUTOFMEMORY;

        HRESULT hr = pCmd->QueryInterface(riid, ppv);
        pCmd->Release();
        return hr;
    }

    IFACEMETHODIMP LockServer(BOOL fLock)
    {
        if (fLock)
            InterlockedIncrement(&g_cRef);
        else
            InterlockedDecrement(&g_cRef);
        return S_OK;
    }

private:
    LONG m_cRef;
    CLSID m_clsid;
};

// DLL Exports
STDAPI DllCanUnloadNow(void)
{
    return (g_cRef == 0) ? S_OK : S_FALSE;
}

STDAPI DllGetClassObject(REFCLSID rclsid, REFIID riid, void **ppv)
{
    *ppv = NULL;
    if (IsEqualCLSID(rclsid, CLSID_KalDrishtiCommand) ||
        IsEqualCLSID(rclsid, CLSID_KalDrishtiQuick) ||
        IsEqualCLSID(rclsid, CLSID_KalDrishtiCase))
    {
        KalDrishtiClassFactory *pFact = new (std::nothrow) KalDrishtiClassFactory(rclsid);
        if (!pFact)
            return E_OUTOFMEMORY;

        HRESULT hr = pFact->QueryInterface(riid, ppv);
        pFact->Release();
        return hr;
    }
    return CLASS_E_CLASSNOTAVAILABLE;
}

BOOL APIENTRY DllMain(HMODULE hModule, DWORD ul_reason_for_call, LPVOID lpReserved)
{
    if (ul_reason_for_call == DLL_PROCESS_ATTACH)
    {
        g_hInst = hModule;
        DisableThreadLibraryCalls(hModule);
    }
    return TRUE;
}


