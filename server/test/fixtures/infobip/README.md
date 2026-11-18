# Infobip fixtures (FD-155)

Every file here is **provisional**: typed from Infobip's public documentation (and its examples' field names), not
captured from Infobip, because no credentials existed when FD-155 was built. The orchestrator captures real ones and
replaces each before the close. Fictional data only: 555 numbers and invented ids.

| File | What it stands for | Status |
| --- | --- | --- |
| `message-sent.json` | `POST /sms/2/text/advanced`, 200, the message accepted (PENDING) | **provisional** |
| `message-rejected.json` | `POST /sms/2/text/advanced`, 200 with the message REJECTED: a trial account texting a number it has not verified (`REJECTED_DESTINATION_NOT_REGISTERED`, 18) | **provisional** |
| `error-401.json` | any request with a wrong API key, 401 (`UNAUTHORIZED`) | **provisional** |
| `error-400.json` | a request Infobip refuses, 400 (`BAD_REQUEST`) | **provisional** |
| `sms-logs.json` | `GET /sms/3/logs?limit=1`, 200 (the connector's test) | **provisional** |
| `inbound-sms.json` | an incoming text from an SMS Inbound message subscription, default format MO_JSON_2, `{ results: [...] }` | **provisional** |
| `report-undeliverable.json` | a delivery report for an UNDELIVERABLE text, `{ results: [...] }` | **provisional** |

Not known until captured: whether HMAC's `X-Hub-Signature` is hex or base64 (both are accepted), and the exact fields a
real subscription's MO_JSON_2 and delivery report carry beyond the ones read here (`messageId`, `from`, `to`, `text`;
`messageId`, `status.groupName`, `error.id`).
