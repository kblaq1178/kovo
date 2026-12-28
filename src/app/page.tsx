import { DemoActions, DemoWindow } from "./components/DemoWindow";
import { DevTabs } from "./components/DevTabs";
import { DotArt } from "./components/DotArt";
import { HeroScene, NavStatus } from "./components/Hero";
import { KovoProvider } from "./components/KovoProvider";
import { LiveReportCard } from "./components/LiveReportCard";
import { ProofParts } from "./components/ProofParts";
import { B, identityCutRows, logoRows, networkRows, paymentRows, stopRows } from "./components/bitmaps";


export default function Page() {
  return (
    <KovoProvider>
      <div className="wrap">
        <header className="nav">
          <a href="#" aria-label="Kovo home"><DotArt rows={logoRows()} pitch={4} r={1.55} /></a>
          <nav className="nav-links" aria-label="Main">
            <NavStatus />
            <a href="#how">How it works</a>
            <a href="#proof">Proof report</a>
            <a href="#developers">Developers</a>
            <a className="btn btn-sm btn-ink" href="#developers">Install locally</a>
          </nav>
        </header>

        <main className="hero">
          <p className="eyebrow">Privacy for AI agents on BNB Chain</p>
          <h1>Your AI agent shouldn&apos;t reveal everything it does.</h1>
          <p className="lede">
            Kovo protects your BNB Chain AI agent in three ways. It sends the agent&apos;s requests through Nym, a private network that hides your IP address. It gives the agent a new wallet for spending, separate from the public wallet people know it by. And it removes extra details from its payments that could reveal what the agent was doing.
          </p>
          <div className="actions">
            <a className="btn btn-main" href="#demo">See Kovo in action</a>
            <a className="btn" href="#developers">Connect your agent</a>
          </div>
          <HeroScene />
          <div className="points">
            <div><DotArt rows={B.globe} pitch={5} r={1.9} /><h3>Hide your IP address.</h3><p>With live Nym, services see Nym&apos;s IP instead of yours.</p></div>
            <div><DotArt rows={B.wallet} pitch={5} r={1.9} /><h3>New wallet each session.</h3><p>A fresh spending wallet, separate from the public identity.</p></div>
            <div><DotArt rows={B.receipt} pitch={5} r={1.9} /><h3>Fewer payment details.</h3><p>Extra details that describe what your agent was buying are removed.</p></div>
            <div><DotArt rows={B.shield} pitch={5} r={1.9} /><h3>Stops if disconnected.</h3><p>If the private connection fails, Kovo stops instead of sending directly.</p></div>
          </div>
        </main>
      </div>

      <section id="problem">
        <div className="wrap">
          <div className="split">
            <h2 className="big">Every time your agent goes online, it leaves clues.</h2>
            <p className="intro">Your agent buys market data, checks BNB Chain, and prepares trades. If it does all of this directly, those services can see the IP address you&apos;re connecting from. If it also pays from its public wallet, anyone watching can follow its spending back to it. And the details in its payment requests can reveal what it was buying and why.</p>
          </div>
          <div className="clues">
            <div className="clue"><DotArt rows={B.globe} pitch={7} r={2.6} /><h3>Where you connect from</h3><p>Every service sees the IP address the request came from.</p></div>
            <div className="clue"><DotArt rows={B.idcard} pitch={7} r={2.6} /><h3>Who is paying</h3><p>The public wallet pays and signs, so its spending is easy to follow.</p></div>
            <div className="clue"><DotArt rows={B.receipt} pitch={7} r={2.6} colors={{ m: "#0B0D10" }} /><h3>What it was buying</h3><p>“pre-trade-signal”, “CAKE/WBNB 15m alpha snapshot for session strategy”.</p></div>
          </div>
        </div>
      </section>

      <section id="how" className="ink on-ink">
        <div className="wrap">
          <div className="split">
            <h2 className="big">Three kinds of privacy, in one connection.</h2>
            <p className="intro">Connect your agent to Kovo, and Kovo handles its requests before they go out.</p>
          </div>
          <div className="cards">
            <div className="card"><div className="art"><DotArt rows={networkRows()} pitch={8} r={2.7} /></div><div><h3>Hide where its requests come from.</h3><p>Kovo sends those requests through Nym, so the receiving service sees Nym&apos;s IP address instead of yours.</p></div></div>
            <div className="card mistc"><div className="art"><DotArt rows={identityCutRows()} pitch={8} r={2.9} /></div><div><h3>Keep its identity separate from its spending.</h3><p>Kovo creates a new spending wallet for each session. Your agent&apos;s public wallet stays out of its payments and trades.</p><p className="artnote">Public identity, the cut, then the new spending wallet.</p></div></div>
            <div className="card"><div className="art"><DotArt rows={paymentRows} pitch={9} r={3.2} /></div><div><h3>Leave out unnecessary details.</h3><p>Kovo removes extra information from payment requests that could reveal what your agent was doing and why.</p></div></div>
          </div>
          <div className="rule-card">
            <DotArt rows={stopRows()} pitch={9} r={3.2} />
            <div><h3>Stop if the private connection fails.</h3><p>If Nym becomes unavailable, Kovo stops your agent&apos;s requests instead of sending them directly.</p></div>
          </div>
        </div>
      </section>

      <section id="demo" className="mist">
        <div className="wrap">
          <div className="split">
            <h2 className="big">See what your agent reveals, with and without Kovo.</h2>
            <p className="intro">Run the same tasks twice. First, connect directly. Then turn on Kovo and compare the IP address, the wallet, and the payment details each service receives.</p>
          </div>
          <DemoActions />
          <DemoWindow />
          <p className="note">This online demo uses a local test connection, so it doesn&apos;t hide your IP address through Nym. To get that protection, run Kovo on your own computer with Nym.</p>
        </div>
      </section>

      <section id="covers">
        <div className="wrap">
          <h2 className="big">Protect the everyday work your agent does.</h2>
          <div className="tasks">
            <div><DotArt rows={B.seller} pitch={6} r={2.3} /><h3>Buying market data</h3><p>Your agent signs for paid data with its separate spending wallet, without the extra details that describe what it is buying, and sends the request through Nym.</p></div>
            <div><DotArt rows={B.rpc} pitch={6} r={2.3} /><h3>Checking BNB Chain</h3><p>Your agent reads blockchain data through Nym, which also handles the lookup of the server&apos;s address.</p></div>
            <div><DotArt rows={B.trade} pitch={6} r={2.3} /><h3>Preparing trades</h3><p>Your agent uses its separate wallet to prepare and sign PancakeSwap trades, and sends them through Nym.</p></div>
          </div>
        </div>
      </section>

      <section id="proof" className="ink on-ink">
        <div className="wrap">
          <div className="split">
            <h2 className="big">Check the protection yourself.</h2>
            <p className="intro">Download a report showing which route each request took, the IP address each service saw, how long each request took, and what information was exposed. You can also simulate a lost connection to confirm that Kovo stops your agent instead of exposing it.</p>
          </div>
          <ProofParts />
          <LiveReportCard />
        </div>
      </section>

      <section id="developers" className="mist">
        <div className="wrap">
          <div className="split">
            <h2 className="big">Add Kovo to the agent you already run.</h2>
            <p className="intro">Kovo runs on your computer. Connect your agent through Kovo&apos;s local proxy, use the SDK in your code, or try it from the command line.</p>
          </div>
          <div className="dev-grid">
            <DevTabs />
            <div>
              <p className="codehead first">Use the SDK</p>
              <pre>{`import { createKovoClient } from "./src/sdk";

const kovo = createKovoClient({
  socks5Url: "socks5h://127.0.0.1:1080",
  mode: "kovo",
});
await kovo.deriveStealthWallet("agent-session");
await kovo.fetchPaidAlpha(process.env.KOVO_ALPHA_URL!);
await kovo.rpc("eth_blockNumber");
await kovo.submitPrivateSwap({ amountInWei: 10n ** 15n });`}</pre>
              <p className="codehead">Or call the local proxy from any language</p>
              <pre>curl.exe http://127.0.0.1:8787/alpha</pre>
            </div>
          </div>
        </div>
      </section>

      <section id="limits" className="tight">
        <div className="wrap">
          <h2 className="big">What Kovo protects, and what it doesn&apos;t.</h2>
          <div className="limits">
            <div><h3>Kovo protects</h3><ul>
              <li>With live Nym, your IP address, hidden from the services your agent contacts.</li>
              <li>Your agent&apos;s public wallet, kept separate from its spending wallet.</li>
              <li>The extra details in its payments, removed before they leave.</li></ul></div>
            <div><h3>Kovo doesn&apos;t</h3><ul>
              <li>Transactions on BNB Chain are still public, including trade amounts.</li>
              <li>Sending money directly from your agent&apos;s public wallet to its spending wallet can link the two.</li>
              <li>Payments are signed but not settled unless live BSC Testnet transactions and the settlement contract are turned on. Then the With-Kovo payment is settled on BSC Testnet in test funds. Funding the spending wallet through Privacy Pools is simulated.</li>
              <li>Trades are signed dry runs unless live BSC Testnet transactions are turned on. Then the With-Kovo trade is broadcast on BSC Testnet with test funds from a testnet sponsor, whose top-up links it to the spending wallet until Privacy Pools replaces it.</li></ul></div>
          </div>
        </div>
      </section>

      <section className="closing ink on-ink">
        <div className="wrap">
          <div className="closing-mark"><DotArt rows={logoRows()} pitch={14} r={5.4} colors={{ "#": "#FFFFFF" }} /></div>
          <h2>Let people know your agent. Keep its activity to yourself.</h2>
          <a className="btn btn-main" href="#developers">Connect your agent</a>
        </div>
      </section>
      <footer className="ink"><div className="wrap">Kovo, a privacy proxy for AI agents on BNB Chain. Built for the BNB Chain Privacy Hackathon, Nym track.</div></footer>
    </KovoProvider>
  );
}
