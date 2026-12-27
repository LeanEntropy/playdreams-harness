# Unity test-run samples

Recorded from Unity 6000.7.0f1 with `com.unity.test-framework` 1.9.0 on Windows, in a throwaway
project, with `-batchmode -runTests`. Changed afterwards: user paths are replaced by `C:/unity-b1`,
stack traces are cut to their first line, and the logs keep only their compile and completion lines.

- `editmode.xml`, `playmode.xml`: one run each of the same test class. `EditSamples.cs.txt` is the
  EditMode one.
- `editmode-pass.xml`: every test passed.
- `no-tests.xml`: a filter that matches nothing. Unity calls this run "Passed" and exits 0.
- `compile-error.log`: the run wrote no results file and exited 1.

What they show: an exception has `label="Error"`, a failed NUnit assertion has no label. An unexpected
error log and a failed `SetUp` have no label either, so they are told apart by their message.
