// SPDX-License-Identifier: MIT

import * as readline from "node:readline";
import { Strategy } from "./strategy.ts";

const rl = readline.createInterface({ input: process.stdin, terminal: false });

// Line-delimited JSON protocol: hello -> batch* -> done.
let bot: Strategy | null = null;

for await (const line of rl) {
  if (line.trim() === "") continue;
  const msg = JSON.parse(line);

  if (msg.type === "hello") {
    if (msg.protocol !== "agent-fun/replay/v2") {
      throw new Error(`unsupported protocol: ${msg.protocol}`);
    }
    bot = new Strategy(msg);
  } else if (msg.type === "batch") {
    if (!bot) throw new Error("batch received before hello");
    const reply = { type: "reply", seq: msg.seq, orders: bot.onBatch(msg) };
    process.stdout.write(JSON.stringify(reply) + "\n");
  } else if (msg.type === "done") {
    break;
  }
}

rl.close();
