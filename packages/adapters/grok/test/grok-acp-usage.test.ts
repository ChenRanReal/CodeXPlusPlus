import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { harnessPermissionModeIdSchema } from "@codexhost/shared-contracts";
import { GrokAcpTransport, type GrokTransportEvent } from "../src/acp-transport.js";

describe("Grok live ACP usage wire", () => {
  it.each(["legacy", "unified"])(
    "configures the %s Session and receives native usage",
    async (protocol) => {
      const root = await mkdtemp(path.join(os.tmpdir(), "grok-acp-usage-"));
      const fixture = path.join(root, "fixture.mjs");
      const command = process.platform === "win32" ? path.join(root, "fixture.cmd") : fixture;
      await writeFile(
        fixture,
        `#!${process.execPath}
import { createInterface } from 'node:readline';
const send = (value) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\\n');
const unified = ${JSON.stringify(protocol === "unified")};
let thinking = 'medium';
createInterface({input:process.stdin}).on('line', line => {
 const request = JSON.parse(line);
 if(request.method==='initialize') send({id:request.id,result:{protocolVersion:1,agentCapabilities:unified?{_meta:{'x.ai/session/turns/list':true}}:{},authMethods:[]}});
 else if(request.method==='session/new') send({id:request.id,result:{sessionId:'fixture'}});
 else if(request.method==='session/load' && unified && request.params._meta?.['x.ai/session/excludeTurns']===true) {
  send({id:request.id,result:{_meta:{'x.ai/session/turnCount':2,'x.ai/session/turnsBackwardsCursor':'last'}}});
 }
 else if(request.method==='_x.ai/session/turns/list' && unified) {
  const newest=request.params.cursor==='last';
  const id=newest?'turn-2':'turn-1';
  const user={type:'update',sessionId:'fixture',update:{sessionUpdate:'user_message_chunk',content:{type:'text',text:id}}};
  send({id:request.id,result:{data:[{id,items:[user]}],nextCursor:newest?'first':null}});
 }
 else if(request.method==='_x.ai/session/usage' && request.params.sessionId==='fixture') send({id:request.id,result:{usage:{costUsdTicks:100000000}}});
 else if(request.method==='session/set_model') {
  const {modelId, _meta} = request.params;
  const result = unified
   ? {modelState:{currentModelId:modelId,availableModels:[{modelId,name:'Grok 4.7',_meta:{
       contextWindow:_meta?.contextWindow,totalContextTokens:256000,
       reasoningEffort:thinking,reasoningEfforts:[{id:'medium',label:'Medium'},{id:'high',label:'High'}],
     }}]}}
   : {model:_meta?.contextWindow===500000?{Ok:modelId}:{Err:'contextWindow must be in _meta'}};
  send({id:request.id,result:{_meta:result}});
 }
 else if(request.method==='session/set_config_option' && unified && request.params.configId==='reasoning_effort') {
  thinking = request.params.value;
  send({id:request.id,result:{configOptions:[{type:'select',id:'reasoning_effort',currentValue:thinking}]}});
 }
 else if(request.method==='session/prompt') {
  if (unified && thinking !== 'high') {
   send({id:request.id,error:{code:-32602,message:'Thinking was not applied'}});
   return;
  }
  const update = (sessionId, value) => send({method:'_x.ai/session_notification',params:{sessionId,update:value}});
  update('foreign', {sessionUpdate:'response_completed',usage:{output_tokens:999}});
  update('fixture', {sessionUpdate:'tool_call_delta_chunk',tool_index:0,arguments_delta:'{"command":'});
  update('fixture', {sessionUpdate:'response_completed',message_id:'request-one',usage:{input_tokens:80,output_tokens:20,cache_read_input_tokens:20,cache_creation_input_tokens:0,reasoning_tokens:5}});
  send({id:request.id,result:{stopReason:'end_turn'}});
 }
});
`,
        { mode: 0o755 },
      );
      if (process.platform === "win32") {
        await writeFile(command, `@echo off\r\n"${process.execPath}" "%~dp0fixture.mjs"\r\n`);
      }
      const transport = new GrokAcpTransport({
        cwd: root,
        command,
        environment: { HOME: root, GROK_HOME: root },
        commandTimeoutMs: 3000,
        closeTimeoutMs: 100,
      });
      try {
        await transport.open({
          kind: "create",
          permissionModeId: harnessPermissionModeIdSchema.parse("ask"),
        });
        expect(await transport.getUsage()).toEqual({ costUsdTicks: 100000000 });
        await transport.setModel("grok-4.7", "high", 500000);
        const events: GrokTransportEvent[] = [];
        await transport.runTurn(
          "fixture",
          (event) => events.push(event),
          async () => ({ outcome: { outcome: "cancelled" } }),
        );
        if (protocol === "unified") {
          const legacyDirectory = path.join(root, "sessions", encodeURIComponent(root), "fixture");
          await mkdir(legacyDirectory, { recursive: true });
          await writeFile(
            path.join(legacyDirectory, "updates.jsonl"),
            JSON.stringify({
              params: {
                sessionId: "fixture",
                update: {
                  sessionUpdate: "user_message_chunk",
                  content: { type: "text", text: "stale legacy history" },
                },
              },
            }),
          );
          expect(await transport.getHistory()).toEqual([
            { type: "user.text", text: "turn-1" },
            { type: "turn.completed", nativeTurnKey: "turn-1" },
            { type: "user.text", text: "turn-2" },
            { type: "turn.completed", nativeTurnKey: "turn-2" },
          ]);
        }
        expect(events).toEqual([
          { type: "tool.input.delta", text: '{"command":' },
          {
            type: "response.completed",
            messageId: "request-one",
            usage: {
              input_tokens: 80,
              output_tokens: 20,
              cache_read_input_tokens: 20,
              cache_creation_input_tokens: 0,
              reasoning_tokens: 5,
            },
          },
        ]);
      } finally {
        await transport.close();
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
