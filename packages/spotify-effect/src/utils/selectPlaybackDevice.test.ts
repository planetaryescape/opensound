import { describe, expect, it } from "vitest";
import type { Device } from "../model/SpotifyObjects";
import { getUsablePlaybackDevices, selectPlaybackDevice } from "./selectPlaybackDevice";

const makeDevice = (overrides: Partial<Device> = {}): Device => ({
  id: "device-1",
  is_active: false,
  is_private_session: false,
  is_restricted: false,
  name: "MacBook Pro",
  type: "Computer",
  volume_percent: 50,
  ...overrides,
});

describe("selectPlaybackDevice", () => {
  it("filters out restricted and null-id devices", () => {
    const devices = [
      makeDevice({ id: null, name: "Unknown" }),
      makeDevice({ id: "", name: "Empty" }),
      makeDevice({ id: "restricted", is_restricted: true, name: "Car" }),
      makeDevice({ id: "speaker", name: "Speaker", type: "Speaker" }),
    ];

    expect(getUsablePlaybackDevices(devices)).toEqual([
      makeDevice({ id: "speaker", name: "Speaker", type: "Speaker" }),
    ]);
  });

  it("prefers an explicitly chosen device when usable", () => {
    const speaker = makeDevice({ id: "speaker", name: "Speaker", type: "Speaker" });
    const activePhone = makeDevice({
      id: "phone",
      name: "iPhone",
      type: "Smartphone",
      is_active: true,
    });

    expect(selectPlaybackDevice([activePhone, speaker], { preferredDeviceId: "speaker" })).toEqual(
      speaker,
    );
  });

  it("falls back to active device when preferred device is offline or restricted", () => {
    const activePhone = makeDevice({
      id: "phone",
      name: "iPhone",
      type: "Smartphone",
      is_active: true,
    });
    const restrictedPreferred = makeDevice({
      id: "speaker",
      name: "Speaker",
      is_restricted: true,
    });

    expect(
      selectPlaybackDevice([restrictedPreferred, activePhone], { preferredDeviceId: "speaker" }),
    ).toEqual(activePhone);
  });

  it("uses preferredTypes order when no device is active", () => {
    const speaker = makeDevice({ id: "speaker", type: "Speaker", name: "Speaker" });
    const desktop = makeDevice({ id: "desktop", type: "Computer", name: "Desktop" });
    const phone = makeDevice({ id: "phone", type: "Smartphone", name: "iPhone" });

    expect(
      selectPlaybackDevice([speaker, desktop, phone], {
        preferredTypes: ["Smartphone", "Computer"],
      }),
    ).toEqual(phone);

    expect(
      selectPlaybackDevice([speaker, desktop], {
        preferredTypes: ["Smartphone", "Computer"],
      }),
    ).toEqual(desktop);
  });

  it("returns null when no usable device exists", () => {
    expect(selectPlaybackDevice([])).toBeNull();
    expect(selectPlaybackDevice([makeDevice({ is_restricted: true })])).toBeNull();
  });
});
