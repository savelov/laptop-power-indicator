# laptop-power-indicator

GNOME top bar indicator for total power and fan speed, for example
`8 W · 3100 RPM`, with the other readings in its menu.

![The menu with simulated IdeaPad (left) and Xiaomi (right) readings](screenshot.png)

It needs one of these drivers:

| Laptop | Driver |
|---|---|
| Lenovo IdeaPad S540-14API | [ideapad-s540-fan](https://github.com/savelov/ideapad-s540-fan) |
| Xiaomi Mi Notebook Pro 15.6 (TM1701) | [tm1701-fan](https://github.com/savelov/tm1701-fan) |

The top bar shows the total (average of three readings, 2 seconds apart) and the
faster fan. The menu shows the latest readings, including the
power going into the battery (+) or out of it (−). On the Xiaomi the total is the
charger's output while plugged in, which includes charging the battery.

## Install

    git clone https://github.com/savelov/laptop-power-indicator
    mkdir -p ~/.local/share/gnome-shell/extensions
    cp -r laptop-power-indicator/laptop-power@savelov ~/.local/share/gnome-shell/extensions/

Log out and back in, then run `gnome-extensions enable laptop-power@savelov`.

It replaces `tm1701-power@savelov` and `s540-power@savelov`; remove those with
`gnome-extensions uninstall`.

## Tested on

- IdeaPad S540-14API, GNOME 50: real sensors, in an isolated GNOME Shell.
- Xiaomi TM1701: **simulated readings only**, GNOME 50. Not yet tried on the
  laptop itself or on GNOME 51.

`bash tests/run.sh real|xiaomi|ideapad OUTDIR` repeats these tests; OUTDIR must not exist.

## Report your laptop's sensors

To see what another laptop provides, on any desktop (GNOME, KDE, ...):

    wget https://raw.githubusercontent.com/savelov/laptop-power-indicator/main/tools/sensor-report.sh
    bash sensor-report.sh

Run it once on the charger and once on battery. It takes about 40 seconds, 25 of
them at full CPU load, only reads sensors and needs no root. It saves
`sensor-report-charger.txt` or `sensor-report-battery.txt` in the current folder,
without serial numbers, computer name or user name.

The indicator itself is for GNOME only; it does not run on KDE Plasma.

## Adding a laptop

Battery and charger are found by type, and the menu is built from the driver's
own hwmon labels. A new driver needs one line in `DRIVERS` in `extension.js`:
its name, and the label of the power reading that is the laptop's total.

License: GPL-2.0
