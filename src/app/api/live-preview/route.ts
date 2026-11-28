export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function localService(request: Request) {
  const url = new URL(request.url);
  // Next may normalize request.url to localhost even when the browser uses
  // 127.0.0.1. Validate the actual Host and Origin together instead.
  const host = request.headers.get("host") || url.host;
  let hostname: string;
  try { hostname = new URL(url.protocol + "//" + host).hostname; } catch { return null; }
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) return null;
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.host !== host || parsed.protocol !== url.protocol) return null;
    } catch { return null; }
  }
  const service = process.env.BROW_PREVIEW_URL;
  const token = process.env.BROW_PREVIEW_TOKEN;
  if (!service || !token || new URL(service).hostname !== "127.0.0.1") return null;
  return { service, token };
}

export async function POST(request: Request) {
  const local = localService(request);
  if (!local) return Response.json({ error: "Start the local preview with python run.py." }, { status: 503 });
  const declared = Number(request.headers.get("content-length"));
  if (declared > 600_000) return new Response(null, { status: 413 });
  try {
    // Limit streamed bodies as well as Content-Length; do not retain images.
    const reader = request.body?.getReader();
    if (!reader) return new Response(null, { status: 400 });
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 600_000) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      chunks.push(value);
    }
    const result = await fetch(local.service + "/repair", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + local.token },
      body: Buffer.concat(chunks), signal: AbortSignal.timeout(15000), cache: "no-store",
    });
    return new Response(result.body, { status: result.status, headers: {
      "Content-Type": result.headers.get("content-type") || "application/json", "Cache-Control": "no-store",
    } });
  } catch {
    return Response.json({ error: "Local preview service is unavailable." }, { status: 503 });
  }
}
