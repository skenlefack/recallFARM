# Changelog web

## Non publie
- Connexion : choix du canal du code a usage unique, SMS (par defaut) ou e-mail. Le corps de `POST /v1/auth/otp/request` ne porte `channel` que pour `email`. Message neutre (aucune indication sur l'existence du compte ou de l'adresse), renvoi dans le meme canal, bascule de canal, attente apres 429 (`retry_after_s`, 60 s a defaut), textes FR/EN par cles `login.*`. Decision du PO du 2026-12-06 (SMS bloques).
