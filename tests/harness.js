// Test extension: drives the indicator inside a headless GNOME Shell and logs "T ..." lines.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const ID = 'laptop-power@savelov', FAKE = GLib.getenv('LAPTOP_POWER_SYSFS');
const ext = () => Main.extensionManager.lookup(ID).stateObj;
const at = (ms, f) => GLib.timeout_add(0, ms, () => { try { f(); } catch (e) { console.log(`T ERROR ${e}`); } return false; });
const dump = what => console.log(`T ${what} | ${ext()._label.text} | ${[...ext()._rows].map(([k, v]) => `${k}=${v.text}`).join('; ')}`);
const put = (file, text) => GLib.file_set_contents(`${FAKE}/class/${file}`, `${text}\n`);

export default class extends Extension {
    enable() {
        at(4000, () => { Main.overview.hide(); ext()._button.menu.open(); });
        at(5500, () => {
            dump('start');
            const f = Gio.File.new_for_path(GLib.getenv('SHOT')).replace(null, false, 0, null);
            new Shell.Screenshot().screenshot(false, f, (o, r) => { o.screenshot_finish(r); f.close(null); });
        });
        if (FAKE) {
            at(6500, () => { put('power_supply/ADP0/online', 0); put('power_supply/BAT0/status', 'Discharging'); put('hwmon/hwmon3/power1_input', GLib.getenv('UNPLUGGED_POWER1')); if (GLib.file_test(`${FAKE}/class/hwmon/hwmon3/throttle_level`, GLib.FileTest.EXISTS)) put('hwmon/hwmon3/throttle_level', 5); });
            at(9500, () => { dump('on battery'); GLib.rename(`${FAKE}/class/hwmon/hwmon3`, `${FAKE}/class/hwmon/hwmon7`); });
            at(12000, () => { dump('driver reloaded'); GLib.rename(`${FAKE}/class/hwmon/hwmon7`, `${FAKE}/gone`); });
            at(14500, () => dump('driver unloaded'));
        }
        at(15000, () => Main.extensionManager.disableExtension(ID));
        at(15500, () => { console.log(`T disabled ${Main.panel.statusArea[ID] === undefined}`); Main.extensionManager.enableExtension(ID); });
        at(17500, () => { dump('enabled again'); console.log(`T error=${Main.extensionManager.lookup(ID).error || 'none'}`); });
    }

    disable() {}
}
