// The hash stock-hashes.json holds for a file: raw bytes for a binary (lib/binary-files.mjs), else
// the installer's normalized text hash. Pass the undecoded bytes; a string is fine for a text file.
// Apart from install-into.mjs, whose export list is frozen, and used by everything that compares a
// file on disk with the stock hashes.
import { hashContent } from "../install-into.mjs";
import { hashFile } from "./binary-files.mjs";

export const hashManaged = (rel, data) => hashFile(rel, data, hashContent);
