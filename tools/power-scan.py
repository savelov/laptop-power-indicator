#!/usr/bin/env python3
"""Records what a laptop's sensors and its embedded controller report on battery
and on the charger, to find a reading of the total power while plugged in.

  sudo python3 -I power-scan.py        (about 6 minutes; follow the instructions)

On battery the true power is known, so the same work is measured both ways.
Read-only: it uses the kernel's ec_sys module with writing off, and changes no
setting. The result is power-scan.tar.gz in the current folder: one row per second,
and the firmware tables DSDT and SSDT. No serial numbers or user names.
"""
import glob, multiprocessing as mp, os, re, signal, subprocess, sys, tarfile, time

TEST = os.environ.get("EC_TEST")                # test: a plain 256-byte file
EC = TEST or "/sys/kernel/debug/ec/ec0/io"
S = 0.04 if TEST else 1
MAXTEMP = 92
TABLES = "/sys/firmware/acpi/tables/"
SUPPLY = "/sys/class/power_supply/"
UID, GID = int(os.environ.get("SUDO_UID", os.getuid())), int(os.environ.get("SUDO_GID", os.getgid()))


def rd(path):
    try:
        with open(path) as f:
            return f.read().strip().replace(",", ".")
    except (OSError, UnicodeDecodeError):
        return ""


def interrupted(*_):
    signal.signal(signal.SIGINT, signal.SIG_IGN)    # once is enough: finish cleanly
    raise KeyboardInterrupt


def burn():
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    while True:
        pass


def supplies(kind):
    return [d for d in sorted(glob.glob(SUPPLY + "*"))
            if rd(d + "/type") == kind and rd(d + "/scope") != "Device"]


def main():
    if not TEST and os.geteuid():
        sys.exit("run with sudo")
    signal.signal(signal.SIGINT, interrupted)
    batteries, mains = supplies("Battery"), supplies("Mains") or supplies("USB")
    if not batteries or not mains:
        sys.exit("needs a battery and a charger entry in " + SUPPLY)
    plugged = lambda: any(rd(d + "/online") == "1" for d in mains)

    files = {}                                  # column -> file
    for d in batteries:
        for f in ("status", "capacity", "power_now", "current_now", "voltage_now", "energy_now", "charge_now"):
            if os.path.exists(f"{d}/{f}"):
                files[f"{os.path.basename(d)}.{f}"] = f"{d}/{f}"
    temps = []
    for d in sorted(glob.glob("/sys/class/hwmon/hwmon*")):
        name = rd(d + "/name")
        if os.path.basename(os.path.realpath(d + "/device/subsystem")) == "power_supply":
            continue
        for f in sorted(os.listdir(d)):
            if re.fullmatch(r"(fan|power|temp|curr|in)\d+_(input|average)", f):
                files[f"{name}.{os.path.basename(d)[5:]}.{f}"] = f"{d}/{f}"
                if name in ("k10temp", "coretemp", "zenpower") and f.startswith("temp"):
                    temps.append(f"{d}/{f}")
    for d in glob.glob("/sys/class/powercap/*:[0-9]*"):
        files["rapl." + os.path.basename(d) + "." + rd(d + "/name")] = d + "/energy_uj"
    for d in glob.glob("/sys/class/backlight/*"):
        files["backlight." + os.path.basename(d)] = d + "/brightness"
    files["cpu0.khz"] = "/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq"

    loaded = False
    if not TEST and not os.path.exists("/sys/module/ec_sys"):
        loaded = subprocess.run(["modprobe", "ec_sys"]).returncode == 0
    if rd("/sys/module/ec_sys/parameters/write_support") not in ("", "N"):
        sys.exit("ec_sys was loaded with write support; run 'sudo modprobe -r ec_sys' first")

    def controller():
        try:
            with open(EC, "rb", buffering=0) as f:
                b = b""
                while len(b) < 256:
                    x = f.read(256 - len(b))
                    if not x:
                        break
                    b += x
            return b if len(b) == 256 else b""
        except OSError:
            return b""

    procs = []

    def stop():
        for p in procs:
            p.terminate()
        for p in procs:
            p.join()
        procs.clear()

    info = ["%s: %s" % (f, rd("/sys/class/dmi/id/" + f)) for f in ("sys_vendor", "product_name", "product_family", "bios_version")]
    info += ["kernel: " + os.uname().release, "lockdown: " + rd("/sys/kernel/security/lockdown")]
    info += [x for x in rd("/proc/cpuinfo").split("\n") if re.match(r"(model name|cpu family|model)\s*:", x)][:3]
    has_ec = bool(controller())
    info.append("controller: " + ("readable" if has_ec else "NOT readable"))
    print("\n".join(info))
    if not has_ec:
        print("The controller cannot be read; recording the other sensors only.")

    out, table = "power-scan.tar.gz", "power-scan.csv"
    try:
        with open(table, "w") as f:
            f.write("t,phase,plugged," + ",".join(files) + "," + ",".join("%02x" % i for i in range(256)) + "\n")
            t0 = time.time()

            def phase(name, secs, load=False):
                print("%s: %d s" % (name, secs), flush=True)
                want = plugged()
                if load:
                    procs.extend(mp.Process(target=burn, daemon=True) for _ in range(os.cpu_count()))
                    for p in procs:
                        p.start()
                end = time.time() + secs * S
                while time.time() < end:
                    b = controller()
                    f.write("%.1f,%s,%d," % (time.time() - t0, name, plugged()) + ",".join(rd(p) for p in files.values()) +
                            "," + ",".join(map(str, b) if b else [""] * 256) + "\n")
                    f.flush()
                    if plugged() != want:
                        print("  the charger was plugged or unplugged; going on")
                        want = plugged()
                    if load and any(int(rd(t) or 0) >= MAXTEMP * 1000 for t in temps):
                        print("  %d C reached, ending the load early" % MAXTEMP)
                        break
                    time.sleep(S)
                stop()

            def wait_for(want, text):
                if not TEST and plugged() != want:
                    print("\n>>> %s <<<" % text, flush=True)
                    while plugged() != want:
                        time.sleep(0.5)

            wait_for(False, "UNPLUG the charger")
            phase("bat-idle", 60)
            phase("bat-load", 80, True)
            phase("bat-cool", 60)
            wait_for(True, "PLUG IN the charger")
            phase("ac-idle", 60)
            phase("ac-load", 70, True)
            phase("ac-cool", 30)
        print("Done.")
    except KeyboardInterrupt:
        print("\nstopped early; what was recorded is kept")
    finally:
        stop()
        if loaded:
            subprocess.run(["modprobe", "-r", "ec_sys"])

    with open("power-scan.txt", "w") as f:
        f.write("\n".join(info) + "\n")
    with tarfile.open(out, "w:gz") as tar:
        def anonymous(i):
            i.uid = i.gid = 0
            i.uname = i.gname = ""
            return i
        for name in (table, "power-scan.txt"):
            tar.add(name, filter=anonymous)
            os.remove(name)
        for path in [TABLES + "DSDT"] + sorted(glob.glob(TABLES + "SSDT*")):
            try:
                with open(path, "rb") as src, open("table.tmp", "wb") as dst:
                    dst.write(src.read())    # sysfs files do not know their size
                tar.add("table.tmp", os.path.basename(path) + ".dat", filter=anonymous)
                os.remove("table.tmp")
            except OSError:
                pass
    os.chown(out, UID, GID)
    print("Saved:", os.path.abspath(out))


if __name__ == "__main__":
    main()
