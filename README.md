# laptop-power-indicator

GNOME top bar indicator for total power and fan speed, for example
`8 W · 3100 RPM`, with the other readings in its menu.

![Simulated readings: a laptop with yogafan (left), the IdeaPad S540 with its own driver (right)](screenshot.png)

It uses whatever sensors Linux reports, so most laptops need no extra driver:

| Reading | Where it comes from |
|---|---|
| Fans | any driver that reports them, such as `yogafan`, `lenovo_wmi_other`, `thinkpad`, `dell_smm`, `hp`, `asus` or `cros_ec` |
| Total power on battery | the battery |
| Total power on the charger | only with [s540_fan](https://github.com/savelov/ideapad-s540-fan) (Lenovo IdeaPad S540-14API) or [tm1701_fan](https://github.com/savelov/tm1701-fan) (Xiaomi TM1701) |
| `CPU 18 W` on the charger | AMD processors with built-in graphics, if they report it: processor and graphics only, not the whole laptop |
| CPU temperature | `k10temp`, `zenpower` or `coretemp` |

Readings a laptop does not have are left out. On the charger, Intel laptops
without one of the two drivers show no power, because Linux lets only root read it.

The top bar shows power (average of three readings, 2 seconds apart) and the
fastest fan. The menu shows the latest readings, including the power going into
the battery (+) or out of it (−). On the Xiaomi the total is the charger's output
while plugged in, which includes charging the battery.

## Install

    git clone https://github.com/savelov/laptop-power-indicator
    mkdir -p ~/.local/share/gnome-shell/extensions
    cp -r laptop-power-indicator/laptop-power@savelov ~/.local/share/gnome-shell/extensions/

Log out and back in, then run `gnome-extensions enable laptop-power@savelov`.

It replaces `tm1701-power@savelov` and `s540-power@savelov`; remove those with
`gnome-extensions uninstall`.

## Tested on

- IdeaPad S540-14API, GNOME 50: real sensors, in an isolated GNOME Shell.
- Asus X505BA (AMD A9-9420): the laptop itself, on battery, with the standard `asus`
  driver. On the charger it can show only the fan, the CPU temperature and the
  battery: its controller was searched and has no reading of the charger's power.
- **Simulated readings only**, GNOME 50: Xiaomi TM1701, Lenovo with `yogafan` and
  with `lenovo_wmi_other`, a ThinkPad with two batteries, a Dell, a laptop with
  only USB-C charging, and one without fans or battery.
- Not yet tried on GNOME 51.

`python3 tests/run.py OUTDIR` repeats these tests; OUTDIR must not exist.

## Report your laptop's sensors

To see what another laptop provides, on any desktop (GNOME, KDE, ...):

    wget https://raw.githubusercontent.com/savelov/laptop-power-indicator/main/tools/sensor-report.sh
    bash sensor-report.sh

Run it once on the charger and once on battery. It takes about 40 seconds, 25 of
them at full CPU load, only reads sensors and needs no root. It saves
`sensor-report-charger.txt` or `sensor-report-battery.txt` in the current folder,
without serial numbers, computer name or user name.

The indicator itself is for GNOME only; it does not run on KDE Plasma.

`tools/power-scan.py` goes further and looks for the total power on the charger.
It records all sensors and the 256 registers of the embedded controller, idle and
under full load, on battery (where the power is known) and on the charger:

    sudo python3 -I power-scan.py

It takes about 6 minutes, asks you to unplug and plug in the charger, and writes
no register. The result, `power-scan.tar.gz`, also holds the firmware tables
(DSDT, SSDT). A controller value that follows the load on the charger could then be
read by a small driver, as in ideapad-s540-fan. Many laptops have none.

## Adding a laptop

A driver that knows the laptop's total power while plugged in needs one line in
`DRIVERS` in `extension.js`: its name, and the label of that power reading. All
other laptops need nothing, as long as Linux reports their sensors.

License: GPL-2.0
