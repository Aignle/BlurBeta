/**
 * Tiny module loader. Importing modules statically for now keeps the build
 * graph simple and lets TypeScript know about every module. To "install" a
 * new module, add it to the array below.
 */

import { curseModule } from '@sie/module-curse';
import { walkonModule } from '@sie/module-walkon';
import type { Module } from '@sie/core';

export const enabledModules: readonly Module[] = [
  curseModule,
  walkonModule,
  // walkonModule,
  // tiktokCurseModule,   // future
  // soundboardModule,    // future
];
