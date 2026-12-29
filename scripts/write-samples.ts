/** Writes the sample STL files and ready-to-open project files next to the sample programs. */
import { writeFileSync } from 'node:fs';
import { writeStl } from '../src/core/mesh';
import { serialize } from '../src/core/project';
import { hmcSample, vmcSample } from '../src/samples';

for (const [name, p] of [['vmc-plate', vmcSample()], ['hmc-cube', hmcSample()]] as const) {
  writeFileSync(`samples/${p.part!.name}`, new Uint8Array(writeStl(p.part!.tris)));
  writeFileSync(`samples/${p.fixture!.name}`, new Uint8Array(writeStl(p.fixture!.tris)));
  writeFileSync(`samples/${name}.project.json`, serialize(p));
}
