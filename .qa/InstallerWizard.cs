using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class InstallerWizard
{
    const uint WM_SETTEXT = 0x000C, WM_GETTEXT = 0x000D;
    const uint BM_GETCHECK = 0x00F0, BM_SETCHECK = 0x00F1, BM_CLICK = 0x00F5;
    delegate bool WindowCallback(IntPtr window, IntPtr parameter);

    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, WindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wparam, string lparam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wparam, StringBuilder text,
        uint flags, uint milliseconds, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool PostMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);

    public static string Text(IntPtr window)
    {
        var buffer = new StringBuilder(1024);
        IntPtr result;
        SendMessageTimeout(window, WM_GETTEXT, (IntPtr)buffer.Capacity, buffer, 2, 200, out result);
        return buffer.ToString();
    }

    public static void SetText(IntPtr window, string text)
    {
        SendMessage(window, WM_SETTEXT, IntPtr.Zero, text);
    }

    public static bool Checked(IntPtr window)
    {
        return SendMessage(window, BM_GETCHECK, IntPtr.Zero, IntPtr.Zero) == (IntPtr)1;
    }

    public static void SetChecked(IntPtr window, bool check)
    {
        SendMessage(window, BM_SETCHECK, (IntPtr)(check ? 1 : 0), IntPtr.Zero);
    }

    public static void Click(IntPtr window)
    {
        if (!PostMessage(window, BM_CLICK, IntPtr.Zero, IntPtr.Zero)) throw new InvalidOperationException("Could not click the wizard button.");
    }

    public static IntPtr Find(int process, string className, string text)
    {
        foreach (var window in Windows(process, false))
        {
            if (ClassName(window) == className && (text.Length == 0 || Text(window).Replace("&", "") == text)) return window;
        }
        return IntPtr.Zero;
    }

    public static IEnumerable<string> Describe(int process)
    {
        foreach (var window in Windows(process, true)) yield return ClassName(window) + " " + Text(window);
    }

    static string ClassName(IntPtr window)
    {
        var buffer = new StringBuilder(128);
        GetClassName(window, buffer, buffer.Capacity);
        return buffer.ToString();
    }

    static List<IntPtr> Windows(int process, bool diagnostic)
    {
        var windows = new List<IntPtr>();
        EnumWindows((root, rootState) =>
        {
            int owner;
            GetWindowThreadProcessId(root, out owner);
            if (owner == process)
            {
                if (diagnostic) windows.Add(root);
                EnumChildWindows(root, (child, childState) =>
                {
                    if (diagnostic || (IsWindowVisible(child) && IsWindowEnabled(child))) windows.Add(child);
                    return true;
                }, IntPtr.Zero);
            }
            return true;
        }, IntPtr.Zero);
        return windows;
    }
}
