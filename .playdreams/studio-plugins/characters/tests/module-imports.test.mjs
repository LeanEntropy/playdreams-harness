import { test } from "node:test";
import assert from "node:assert/strict";
import { codeOnly, importsIn } from "../client/module-imports.js";

const names = source=>importsIn(source).map(i=>i.name);

test("comments of every kind are no code, and the rest keeps its place",()=>{
  for (const source of [`/* import x from "./old.js" */\nlet a;`,`let a; // import x from "./old.js"`,
    `/**\n * import { X } from "./old.js";\n */`,`let a = 1; /* x */ /* import "./old.js" */`,
    `const f = 4 / 2; // from "./old.js"`]) {
    assert.deepEqual(names(source),[],source);
    assert.equal(codeOnly(source).length,source.length);
    assert.equal(codeOnly(source).split("\n").length,source.split("\n").length);
  }
  assert.deepEqual(names(`import /* the old one was "./a.js" */ x from /* now */ "three"; // was "./b.js"`),["three"]);
});

test("nothing that only looks like a comment hides a real import",()=>{
  const real = `\nimport x from "./real.js";\nconst end = "*/";`;
  for (const start of [`const a = "/*";`,`const a = '//', b = '/*';`,"const a = `/*`;","const a = `//${ `/*` }/*`;",
    `const a = /[/*]/;`,`const a = /\\/*/g;`,`const a = [/[/*]/];`,`f(/[/*]/);`,`const a = () => /[/*]/;`,
    `function f() { return /[/*]/; }`,`if (a) /[/*]/.test(b);`,`{ let a; } /[/*]/.test(b);`,`const a = "\\"/*";`,
    `const a = b ? /[/*]/ : 1;`,`const a = 1 / 2 / 3;`,`let a = (1 + 2) / 3, b = 4 / 5;`,`a++ / 2; "/*";`,
    `const a = x.return / 2; "/*";`,"const a = `${ {b:1}.b }/*`;","const a = `\\`/*`;"])
    assert.deepEqual(names(start+real),["./real.js"],start);
  assert.deepEqual(names(`import "a";import{b}from"b";export*from'c';import d,{e}from "d"`),["a","b","c","d"]);
});

test("words in strings and calls are no imports",()=>{
  for (const source of [`const a = ' import "./x.js"';`,"const a = `\nimport x from './x.js';\n`;",`const w = ["import","from"];`,
    `Array.from("abc");`,`a.import ("x");`]) assert.deepEqual(names(source),[],source);
});

test("an import's place in the source is that of its quoted name",()=>{
  const source = `/* " */ import x from "three";`, [{name,start,end}] = importsIn(source);
  assert.deepEqual([name,source.slice(start,end)],["three",`"three"`]);
});

// Counts how often the source is read, not the time: the same on a busy computer.
function reads(source) {
  let count = 0;
  const counted = new Proxy(new String(source),{get(target,key){
    if (typeof key==="string" && /^\d+$/.test(key)) count++;
    const value = target[key];
    return typeof value==="function" ? value.bind(target) : value;
  }});
  assert.equal(codeOnly(counted),codeOnly(source));
  return count;
}

test("slashes that never close a regular expression cost one pass, not one each",()=>{
  for (const part of ["=/[","(/[","=/\\/[","=/[\\]","=/[/*","=/[x\\\n"]) {
    const small = reads(part.repeat(500)), large = reads(part.repeat(1000));
    assert.ok(large<small*2.1,`${JSON.stringify(part)}: ${small} reads, then ${large} for twice the size`);
  }
});
