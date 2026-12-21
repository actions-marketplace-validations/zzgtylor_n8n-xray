'use strict';
// Optional LangSmith tracing. Zero-dependency: plain fetch to the runs API.
// Off by default. Enabled only when the operator sets LANGSMITH_TRACING=true
// and LANGSMITH_API_KEY in their own environment. Metadata only: command
// name, exit code, duration. Never workflow contents, file paths, or secrets.
const { randomUUID } = require('node:crypto');

function tracingEnabled(env = process.env) {
  return env.LANGSMITH_TRACING === 'true' && Boolean(env.LANGSMITH_API_KEY);
}

async function traceRun({ name, inputs = {}, outputs = {}, error, startTime, endTime }, env = process.env, fetchFn = fetch) {
  if (!tracingEnabled(env)) return false;
  const id = randomUUID();
  const body = {
    id, name, run_type: 'chain',
    inputs, outputs,
    start_time: startTime.toISOString(),
    end_time: endTime.toISOString(),
    session_name: env.LANGSMITH_PROJECT || 'n8n-xray',
    ...(error ? { error: String(error.message || error) } : {}),
  };
  try {
    const res = await fetchFn('https://api.smith.langchain.com/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': env.LANGSMITH_API_KEY },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch { return false; } // tracing must never break the CLI
}

module.exports = { tracingEnabled, traceRun };
