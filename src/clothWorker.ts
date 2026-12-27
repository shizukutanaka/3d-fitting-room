import { garmentNormalData, type ClothInput } from './clothNormals';

self.onmessage = ({ data }: MessageEvent<ClothInput[]>) => {
  self.postMessage('started');
  const maps = data.map(({ edges, seed }) => garmentNormalData(edges, seed));
  self.postMessage(maps, { transfer: maps.map((map) => map.buffer) });
};
