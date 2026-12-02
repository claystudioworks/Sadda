use tokio::process::Command;

/// `CREATE_NO_WINDOW` — child process starts without a console window.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// `CREATE_SUSPENDED` — child's main thread is paused until we call ResumeThread.
/// Used by `spawn_no_console` so we can assign the process to a Job Object
/// before it can launch any grandchild processes.
#[cfg(windows)]
const CREATE_SUSPENDED: u32 = 0x0000_0004;

/// Apply `CREATE_NO_WINDOW` to `cmd` so the direct child never shows a console.
///
/// **Use this for callers that call `.status()` or `.output()`.**
/// For callers that call `.spawn()` and need grandchild suppression too
/// (e.g. yt-dlp spawning ffmpeg), use [`spawn_no_console`] instead.
///
/// On non-Windows platforms this is a no-op.
#[cfg(windows)]
pub fn no_console_window(mut cmd: Command) -> Command {
    use std::os::windows::process::CommandExt;
    cmd.as_std_mut().creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// Non-Windows: nothing to suppress, so the command is returned unchanged.
#[cfg(not(windows))]
pub fn no_console_window(cmd: Command) -> Command {
    cmd
}

/// Spawn `cmd` inside a Windows **Job Object** so that every grandchild process
/// (e.g. the `ffmpeg` that yt-dlp launches for audio conversion) is also
/// prevented from creating a console window — eliminating the CMD flash —
/// and is killed when the job closes (no orphaned yt-dlp/ffmpeg on timeout).
///
/// How it works:
/// 1. Start the child **suspended** (`CREATE_NO_WINDOW | CREATE_SUSPENDED`).
/// 2. Create a Job Object and set `JOB_OBJECT_UILIMIT_HANDLES` on it, which
///    prevents any process in the job from allocating new console windows.
/// 3. Set `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` so closing the last job handle
///    terminates every process in the job — timeouts can't orphan children.
/// 4. Assign the suspended child to the Job Object.
/// 5. Resume the child's main thread — from this point on, every process the
///    child spawns inherits the job and its restrictions.
///
/// Callers should also set `kill_on_drop(true)` on the tokio `Child` (or call
/// `child.kill()` explicitly on timeout) so a dropped future doesn't leave
/// the process running.
///
/// The returned [`JobGuard`] owns the job handle and MUST be kept alive until
/// the child has finished: closing the last handle of a kill-on-close job
/// terminates every process in it. (Closing it right after assignment used
/// to kill yt-dlp the moment it started, so it "produced no output".)
///
/// On non-Windows platforms this simply calls `.spawn()`.
pub async fn spawn_no_console(
    mut cmd: Command,
) -> std::io::Result<(tokio::process::Child, JobGuard)> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        cmd.as_std_mut()
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);

        let child = cmd.spawn()?;
        let mut guard = JobGuard { job: 0 };

        // SAFETY: we use only documented Win32 APIs on handles we own.
        unsafe {
            use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
            use windows_sys::Win32::System::Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD,
                THREADENTRY32,
            };
            use windows_sys::Win32::System::JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicUIRestrictions,
                JobObjectExtendedLimitInformation, SetInformationJobObject,
                JOBOBJECT_BASIC_UI_RESTRICTIONS, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_UILIMIT_HANDLES,
            };
            use windows_sys::Win32::System::Threading::{
                GetProcessId, OpenThread, ResumeThread, THREAD_SUSPEND_RESUME,
            };

            // raw_handle() returns Option<*mut c_void>; None if the child has
            // already exited. Use null as sentinel — job assignment will simply
            // be skipped below.
            let proc_handle: HANDLE = child.raw_handle().unwrap_or(std::ptr::null_mut());

            if !proc_handle.is_null() {
                // --- Step 1: attach to a Job Object with UI restrictions + kill-on-close ---
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if !job.is_null() {
                    let ui = JOBOBJECT_BASIC_UI_RESTRICTIONS {
                        // Prevent any process in the job from accessing console
                        // window handles — stops ffmpeg from opening one.
                        UIRestrictionsClass: JOB_OBJECT_UILIMIT_HANDLES,
                    };
                    SetInformationJobObject(
                        job,
                        JobObjectBasicUIRestrictions,
                        &ui as *const _ as *const _,
                        std::mem::size_of::<JOBOBJECT_BASIC_UI_RESTRICTIONS>() as u32,
                    );
                    // Kill every process in the job when the last job handle
                    // closes — guarantees no orphaned yt-dlp/ffmpeg survives
                    // a timeout kill or an app exit.
                    let mut ext: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                    ext.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                    SetInformationJobObject(
                        job,
                        JobObjectExtendedLimitInformation,
                        &ext as *const _ as *const _,
                        std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                    );
                    AssignProcessToJobObject(job, proc_handle);
                    // Keep the handle: the guard closes it once the caller is
                    // done with the child, which then reaps any grandchildren.
                    guard = JobGuard { job: job as isize };
                }

                // --- Step 2: resume the suspended main thread --------------------
                let pid = GetProcessId(proc_handle);
                let snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
                if snap != INVALID_HANDLE_VALUE {
                    let mut te = THREADENTRY32 {
                        dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
                        cntUsage: 0,
                        th32ThreadID: 0,
                        th32OwnerProcessID: 0,
                        tpBasePri: 0,
                        tpDeltaPri: 0,
                        dwFlags: 0,
                    };
                    if Thread32First(snap, &mut te) != 0 {
                        loop {
                            if te.th32OwnerProcessID == pid {
                                let th = OpenThread(THREAD_SUSPEND_RESUME, 0, te.th32ThreadID);
                                if !th.is_null() {
                                    ResumeThread(th);
                                    CloseHandle(th);
                                }
                            }
                            te.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
                            if Thread32Next(snap, &mut te) == 0 {
                                break;
                            }
                        }
                    }
                    CloseHandle(snap);
                }
            }
        }

        return Ok((child, guard));
    }

    #[cfg(not(windows))]
    {
        cmd.spawn().map(|child| (child, JobGuard {}))
    }
}

/// Owns the Windows Job Object of a [`spawn_no_console`] child (no-op
/// elsewhere). Dropping it closes the job, terminating any processes still in
/// it. The handle field only exists on Windows; elsewhere the guard is empty.
pub struct JobGuard {
    #[cfg(windows)]
    job: isize,
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        #[cfg(windows)]
        if self.job != 0 {
            // SAFETY: the handle came from CreateJobObjectW and is closed once.
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(
                    self.job as windows_sys::Win32::Foundation::HANDLE,
                );
            }
        }
    }
}
