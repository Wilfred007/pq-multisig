# Narration script: record your voice

The video is exactly **2:50** (exported at 1.1×). Record **one file per line**, named exactly as shown (e.g. `01-intro.m4a`). Voice Memos on iPhone or QuickTime on the Mac (File → New Audio Recording) both work; .m4a, .wav or .mp3 are fine.

**Tips**
- Quiet room, phone about a hand-width from your mouth, same spot for every line.
- Leave a second of silence before and after each line (it is trimmed automatically).
- Aim for roughly the **target length**: the video is paced to it. A little longer or shorter is fine; the closing card adjusts so the video still ends at exactly 2:50.
- Say it naturally; the captions show the written version, so small wording changes are OK (tell me and I will update the captions).

**Then put all files in one folder and run:**

```bash
cd ~/Documents/pq-multisig/demo-video && node voice.mjs ~/Desktop/gildado-voice && node build.mjs --audio out/audio/voice
```

That rebuilds `out/gildado-labs-demo.mp4` with your voice. For frame-perfect pacing to your exact timing, a fresh recording can be paced to your clips: `node record.mjs --audio out/audio/voice` (needs open EVM windows), then the same build command.

| File | Target | Say |
|---|---|---|
| `01-intro.m4a` | 6.5 s | Hi, my name is Wilfred, and this is my project submission for the hackathon. It is called Gildado Labs. |
| `02-problem.m4a` | 11.7 s | Almost every crypto treasury, including multisig wallets, is protected by E-C-D-S-A keys. On Q-Day, quantum computers can break those keys, and an attacker could empty the treasury. |
| `03-solution.m4a` | 13.9 s | Gildado Labs is a multisig treasury on QoreChain ("Core Chain") that splits actions by risk. Small payments need two of three owners. Large transfers also need an M-L-D-S-A eighty-seven post-quantum signature, and wallet changes add a timelock. |
| `04-treasury.m4a` | 9.8 s | This is a live, two-of-three treasury on the QoreChain ("Core Chain") testnet. Everything here is read straight from the contract: the balance, the limits, and today's spending budget. |
| `05-owners.m4a` | 10.5 s | Each owner has two keys: an everyday wallet key, and an M-L-D-S-A eighty-seven key, registered with the treasury. Only those registered quantum keys can approve the risky actions. |
| `06-small-propose.m4a` | 7.2 s | Let's start with a small payment. Alice proposes sending a little to Carol, and the app already knows it only needs owner approvals. |
| `07-small-confirm.m4a` | 2.5 s | Bob, a second owner, confirms it. |
| `08-small-execute.m4a` | 6.6 s | With two of three approvals, he executes it. No post-quantum signature needed, just like a normal multisig. |
| `09-large-propose.m4a` | 8.2 s | Now a bigger transfer. As soon as the amount goes over the small limit, it becomes a large payment, which also needs a post-quantum signature. |
| `10-large-confirm.m4a` | 1.7 s | Bob confirms this one too. |
| `11-try-without-pq.m4a` | 5.4 s | But if we try to execute it with E-C-D-S-A signatures alone, the contract refuses. |
| `12-drill-intro.m4a` | 7.8 s | Now, the worst case. In the Q-Day drill, an attacker holds every owner's E-C-D-S-A key, and a quantum key of their own. |
| `13-drill-run.m4a` | 8.8 s | They try to drain the treasury, use their own quantum key, swap an owner's key, raise the limits, and add themselves as an owner. Every path is blocked. |
| `14-execute-pq.m4a` | 10.2 s | Only a real owner's quantum key unlocks a large transfer. Bob signs it with M-L-D-S-A eighty-seven in his browser, QoreChain ("Core Chain") verifies it on chain, and the money moves. |
| `15-activity.m4a` | 13.2 s | Behind that click, the browser created a real M-L-D-S-A eighty-seven signature, four thousand six hundred and twenty-seven bytes, in a few milliseconds. The activity log shows it, next to the confirmed transaction. |
| `16-history.m4a` | 10.4 s | Every proposal records how it was approved, straight from the chain. E-C-D-S-A only, for the small payment, and M-L-D-S-A eighty-seven verified, for the large one. |
| `17-critical-propose.m4a` | 6.9 s | Changing the wallet itself is the most sensitive action. Alice proposes a new timelock, and the app marks it as critical. |
| `18-critical-confirm.m4a` | 3.2 s | Bob approves it, and a five-minute countdown starts. |
| `19-critical-early.m4a` | 8.4 s | Even with a valid quantum signature, executing it early is refused. That gives the other owners time to spot a bad change, and cancel it. |
| `20-closing.m4a` | 8.8 s | Gildado Labs keeps team treasuries safe, even after Q-Day. Quantum-safe treasury. Multisig that holds. Thank you for watching. |

**Pronunciation:** Gildado = "gil-DAH-doh" · QoreChain = "Core Chain" · ECDSA = "E-C-D-S-A" · ML-DSA-87 = "M-L-D-S-A eighty-seven" · Q-Day = "Q Day".
