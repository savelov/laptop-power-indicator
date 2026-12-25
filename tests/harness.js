// Test extension: runs the indicator inside a headless GNOME Shell, over real sensors or
// one simulated laptop after another, and logs what it shows as "T ..." lines.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const ID = 'laptop-power@savelov', DIR = GLib.getenv('TEST_DIR');
const manager = Main.extensionManager;
const sleep = ms => new Promise(done => GLib.timeout_add(0, ms, () => { done(); return false; }));
const sh = command => GLib.spawn_command_line_sync(`sh -c '${command}'`);

function dump(what) {
    const {_label, _rows} = manager.lookup(ID).stateObj;
    const rows = [..._rows].filter(([, r]) => r.item.visible).map(([k, r]) => `${k}=${r.value.text}`);
    console.log(`T ${what} | ${_label.text} | ${rows.join('; ')}`);
}

async function shot(name) {
    manager.lookup(ID).stateObj._button.menu.open();
    await sleep(500);
    const f = Gio.File.new_for_path(`${DIR}/${name}.png`).replace(null, false, 0, null);
    await new Promise(done => new Shell.Screenshot().screenshot(false, f, (o, r) => {
        o.screenshot_finish(r);
        f.close(null);
        done();
    }));
}

async function run() {
    await sleep(3000);
    Main.overview.hide();
    for (const laptop of GLib.getenv('TEST_LAPTOPS').split(' ')) {
        manager.disableExtension(ID);
        if (Main.panel.statusArea[ID])
            console.log('T ERROR still in the panel after disable');
        if (laptop !== 'real')
            sh(`ln -sfn ${DIR}/${laptop} ${DIR}/sys`);
        manager.enableExtension(ID);
        await sleep(1200);
        dump(`${laptop} plugged in`);
        await shot(laptop);
        if (laptop === 'real')
            continue;
        for (const step of ['on battery', 'driver gone', 'driver back']) {
            const script = `${DIR}/${laptop}/${step}.sh`;
            if (!GLib.file_test(script, GLib.FileTest.EXISTS))
                continue;
            sh(`cd "${DIR}/${laptop}/class" && sh "${script}"`);
            await sleep(4500);
            dump(`${laptop} ${step}`);
        }
    }
    const error = manager.lookup(ID).error;
    console.log(`T done${error ? ` ERROR ${error}` : ''}`);
}

export default class extends Extension {
    enable() { run().catch(e => console.log(`T ERROR ${e}\n${e.stack}`)); }
    disable() {}
}
