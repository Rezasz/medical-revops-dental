# Twilio fixtures (FD-154)

Every file here is **provisional**: typed from Twilio's documentation, not captured from Twilio, because no
credentials existed when FD-154 was built. The orchestrator captures real ones and replaces each before the close.
Fictional data only: 555 numbers and an invented account.

| File | What it stands for | Status |
| --- | --- | --- |
| `message-created.json` | `POST /2010-04-01/Accounts/{Sid}/Messages.json`, 201 | **provisional** |
| `error-401.json` | any request with a wrong Auth Token, 401 (error 20003) | **provisional** |
| `error-400-invalid-to.json` | a send to a number Twilio refuses, 400 (error 21211) | **provisional** |
| `account-fetched.json` | `GET /2010-04-01/Accounts/{Sid}.json`, 200 (the connector's test) | **provisional** |
| `inbound-sms.form` | the inbound SMS webhook's form body | **provisional** |
| `status-undelivered.form` | the status callback's form body for a carrier-filtered text (error 30034) | **provisional** |
