// Regenerates schema/config.schema.json from the configuration validator.
// Run after "npm run build": npm run schema
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { configSchema } from '../dist/config.js';

const schema = z.toJSONSchema(configSchema, { io: 'input' });
schema.$id = 'https://raw.githubusercontent.com/marioarce/scoped-shell/main/schema/config.schema.json';
schema.title = 'scoped-shell configuration';
writeFileSync(
  new URL('../schema/config.schema.json', import.meta.url),
  `${JSON.stringify(schema, null, 2)}\n`,
);
console.log('Wrote schema/config.schema.json');
