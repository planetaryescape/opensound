import type { Device } from "../model/SpotifyObjects";

export type UsableDevice = Omit<Device, "id"> & {
  readonly id: string;
};

export interface SelectPlaybackDeviceOptions {
  readonly preferredDeviceId?: string;
  readonly preferredTypes?: ReadonlyArray<string>;
}

export const getUsablePlaybackDevices = (devices: ReadonlyArray<Device>): Array<UsableDevice> => {
  const usable: Array<UsableDevice> = [];

  for (const device of devices) {
    if (device.id !== null && device.id.length > 0 && !device.is_restricted) {
      usable.push({ ...device, id: device.id });
    }
  }

  return usable;
};

export const selectPlaybackDevice = (
  devices: ReadonlyArray<Device>,
  options?: SelectPlaybackDeviceOptions,
): UsableDevice | null => {
  const usable = getUsablePlaybackDevices(devices);

  if (usable.length === 0) {
    return null;
  }

  if (options?.preferredDeviceId !== undefined) {
    const preferred = usable.find((device) => device.id === options.preferredDeviceId);
    if (preferred !== undefined) {
      return preferred;
    }
  }

  const active = usable.find((device) => device.is_active);
  if (active !== undefined) {
    return active;
  }

  for (const type of options?.preferredTypes ?? []) {
    const matchingType = usable.find((device) => device.type === type);
    if (matchingType !== undefined) {
      return matchingType;
    }
  }

  return usable[0] ?? null;
};
