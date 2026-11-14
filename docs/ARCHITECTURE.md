# Architecture

Medical RevOps is one app server, a second process that plays every outside system, and one SQLite file per process.
Dashed boxes and edges are planned: the real systems that the mocks stand in for, and nothing else.

```mermaid
flowchart LR
  subgraph Users
    Staff["Front office and clinical staff"]
    Admins["Admins and the break-glass owner"]
    Patients["Patients<br/>fictional"]
    Visitors["Website visitors"]
  end

  subgraph Apps
    StaffApp["Staff app<br/>React 19 PWA"]
    Site["Hosted website<br/>server-rendered HTML"]
    Sim["Patient simulator<br/>mocks pages"]
  end

  subgraph Services
    App["App server<br/>Fastify 5 · Node 24.22.0<br/>assistant engine, send gate,<br/>workflows and scheduler, connectors, push"]
    Mocks["Mocks<br/>Fastify 5 · second process"]
  end

  subgraph Data
    AppDb[("lead-desk.sqlite<br/>SQLite, better-sqlite3")]
    MocksDb[("mocks.sqlite<br/>SQLite, disposable")]
    WaAuth[("wa-auth<br/>files")]
  end

  subgraph External
    Llm["LLM<br/>DeepInfra · OpenAI"]
    WhatsApp["WhatsApp<br/>Baileys"]
    Push["Web Push<br/>VAPID"]
    Dentrix["Dentrix<br/>MCP"]:::planned
    Sms["SMS and email<br/>10DLC provider"]:::planned
    Voice["Voice<br/>provider"]:::planned
    Platforms["Review, social and ads platforms<br/>MCP"]:::planned
  end

  subgraph Hosting
    Traefik["Traefik<br/>Dokploy proxy"]
    Compose["Docker Compose<br/>app + mocks"]
  end

  Staff --> StaffApp
  Admins --> StaffApp
  Visitors --> Site
  Patients --> Sim
  StaffApp -- "HTTPS JSON" --> App
  Site --> App
  Sim --> Mocks
  App -- "MCP and provider APIs,<br/>internal network" --> Mocks
  Mocks -- "signed webhooks" --> App
  App --> Llm
  App --> WhatsApp
  App --> Push
  App --> AppDb
  App --> WaAuth
  Mocks --> MocksDb
  Traefik --> App
  Compose -- runs --> App
  Compose -- runs --> Mocks

  Mocks -.-> Dentrix
  Mocks -.-> Sms
  Mocks -.-> Voice
  Mocks -.-> Platforms

  classDef planned stroke-dasharray: 5 5
```

## The zones
- **Users.** Staff and admins use the staff app; the owner is the break-glass sign-in, never a staff member. Patients
  are fictional and write through the simulator; visitors meet the hosted website.
- **Apps.** The staff app is `web/`, served by the app server. The website is `server/src/site/`, on its own host name.
  The simulator pages are the mocks' (`server/src/mocks/sim/`).
- **Services.** The app server is `server/src/` (`main.ts`, `routes/`, `assistant/`, `actions/`, `gate/`, `workflows/`,
  `connectors/`). The mocks are `server/src/mocks/`, in the same image; app code never imports them.
- **Data.** `lead-desk.sqlite` keeps its first name so an existing data folder is found; its schema is
  `server/migrations/`. `mocks.sqlite` belongs to the mocks and may be deleted.
- **External.** The model, WhatsApp and Web Push are real. Dentrix, SMS and email, voice and the review, social and ads
  platforms are mocks today, each behind a connector, so a real one is an adapter, not an app change.
- **Hosting.** Compose runs both services from one image (`docker-compose.prod.yml`). Traefik on Dokploy routes
  `PUBLIC_HOST` and `SITE_HOST` to the app; the mocks are reachable only through an SSH tunnel.
