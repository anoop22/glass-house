// Start or stop its computer from a shell, with the same code the keeper uses.
//   node tools/computer.mjs start|stop|ip|status
import { Lume } from "../vm/lume.mjs";
const lume = new Lume();
const cmd = process.argv[2];
const out = cmd === "start" ? await lume.start()
  : cmd === "stop" ? await lume.stop()
  : cmd === "ip" ? await lume.ip()
  : { pid: await lume.runPid(), ip: await lume.ip() };
console.log(JSON.stringify(out));
