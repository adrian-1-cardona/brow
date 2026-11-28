import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../src/app/api/live-preview/route";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function configure() {
  vi.stubEnv("BROW_PREVIEW_URL", "http://127.0.0.1:8750");
  vi.stubEnv("BROW_PREVIEW_TOKEN", "private-test-token");
}

function request(origin = "http://127.0.0.1:3000", body = "{}") {
  return new Request("http://localhost:3000/api/live-preview", {
    method: "POST", body,
    headers: { Host: "127.0.0.1:3000", Origin: origin, "Content-Type": "application/json" },
  });
}

describe("local live preview proxy", () => {
  it("accepts matching browser Host/Origin even when Next normalizes the URL to localhost", async () => {
    configure();
    const network = vi.fn().mockResolvedValue(new Response("repaired", { headers: { "Content-Type": "image/png" } }));
    vi.stubGlobal("fetch", network);
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("repaired");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(network).toHaveBeenCalledWith("http://127.0.0.1:8750/repair", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer private-test-token" }),
    }));
  });
  it("rejects requests from other websites without forwarding any image", async () => {
    configure();
    const network = vi.fn(); vi.stubGlobal("fetch", network);
    expect((await POST(request("https://another.example"))).status).toBe(503);
    expect(network).not.toHaveBeenCalled();
  });
  it("does not send images to a remote repair service", async () => {
    configure(); vi.stubEnv("BROW_PREVIEW_URL", "https://remote.example");
    const network = vi.fn(); vi.stubGlobal("fetch", network);
    expect((await POST(request())).status).toBe(503);
    expect(network).not.toHaveBeenCalled();
  });
  it("limits streamed bodies even if Content-Length is absent", async () => {
    configure();
    const network = vi.fn(); vi.stubGlobal("fetch", network);
    expect((await POST(request(undefined, "x".repeat(600001)))).status).toBe(413);
    expect(network).not.toHaveBeenCalled();
  });
  it("reports an unavailable service without exposing its address or token", async () => {
    configure(); vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("connection refused")));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private-test-token");
  });
});
