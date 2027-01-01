# Analyzer optimization experiment

Measured on the current Linux/Node 24.24.0 environment on 2027-01-01. This is a
**synthetic local CPU microbenchmark**, not Stellar testnet execution, TPS or a
validator scheduling benchmark.

Workload: 1,000 calls, each reading the same 16 keys and writing none. Five runs
per implementation; compare the median elapsed `performance.now()` time.

| Implementation | Median |
| --- | ---: |
| Enumerate every pair at a key, then skip read/read | 111.361494 ms |
| Enumerate only writer/reader and writer/writer pairs | 5.373148 ms |

Observed median improvement: approximately 20.7× for this deliberately read-heavy
case. No 100× claim is made. Results depend on workload, runtime and warm-up;
write-heavy workloads must still enumerate their actual conflict pairs.

The root cause was quadratic work enumerating read/read combinations that can
never conflict. The writer-indexed implementation avoids that work without
changing the required pair output. `test/oracle.test.ts` compares exact pairs and
keys with an independent naive algorithm on 300 deterministic mixed workloads,
including duplicate keys and read/write overlap, plus an all-read boundary case.

Reproduction after `npm run build`:

```sh
node --input-type=module -e '
import {performance} from "node:perf_hooks";
import {analyzeFootprints} from "./dist/analyzer.js";
const keys=Array.from({length:16},(_,i)=>`k${i}`);
const calls=Array.from({length:1000},(_,i)=>({id:`c${i}`,footprint:{readOnly:keys,readWrite:[]}}));
const times=[];
for(let i=0;i<5;i++){
  const start=performance.now();
  const r=analyzeFootprints(calls);
  if(r.conflictCount!==0)throw Error("bad result");
  times.push(performance.now()-start);
}
console.log({milliseconds:times,median:[...times].sort((a,b)=>a-b)[2]});
'
```

The original baseline implementation is documented by the first row, not
retained as unused production code. The independent naive test oracle remains.
