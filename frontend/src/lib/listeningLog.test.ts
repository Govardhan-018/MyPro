import { describe, expect, it } from "vitest";
import { LISTEN_MIN_SECONDS, listeningSessionBody } from "./listeningLog";

describe("listeningSessionBody", () => {
  const t0 = Date.parse("2026-12-07T10:00:00Z");

  it("records one stretch of playback with its positions", () => {
    const body = listeningSessionBody({ startedAt: t0, startSeconds: 120.4 }, t0 + 15 * 60_000, 1020.6, "id-1");
    expect(body).toEqual({
      id: "id-1",
      started_at: "2026-12-07T10:00:00.000Z",
      ended_at: "2026-12-07T10:15:00.000Z",
      start_seconds: 120,
      end_seconds: 1021,
    });
  });

  it("drops a stretch too short to be listening", () => {
    expect(listeningSessionBody({ startedAt: t0, startSeconds: 0 }, t0 + (LISTEN_MIN_SECONDS - 1) * 1000, 5)).toBeNull();
    expect(listeningSessionBody({ startedAt: t0, startSeconds: 0 }, t0 - 1000, 5)).toBeNull();
  });

  it("never sends a negative position", () => {
    const body = listeningSessionBody({ startedAt: t0, startSeconds: -3 }, t0 + 60_000, -1);
    expect(body).toMatchObject({ start_seconds: 0, end_seconds: 0 });
  });
});

it('preserves source-specific listening session provenance',()=>{
  const t=Date.parse("2026-12-07T10:00:00Z");
  expect(listeningSessionBody({startedAt:t,startSeconds:90,playbackSource:"rss",playbackSourceId:"episode-guid"},t+60000,150,"session")).toMatchObject({playback_source:"rss",playback_source_id:"episode-guid",start_seconds:90,end_seconds:150});
});
