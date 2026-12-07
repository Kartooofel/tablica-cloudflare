# Tablica do korepetycji (Cloudflare)

Wspólna tablica na żywo. Korepetytor ma konto i listę tablic, uczeń wchodzi przez link `adres/#KOD`. Działa całą dobę na serwerach Cloudflare, w darmowym planie, bez osobnej bazy.

## Uruchomienie

1. Załóż konto na [dash.cloudflare.com](https://dash.cloudflare.com/sign-up) (plan Free).
2. **Workers & Pages → Create → import z GitHuba**, wybierz to repo. Nazwa projektu musi zostać `tablica-cloudflare`, polecenie wdrożenia `npx wrangler deploy`, polecenie budowania puste.
3. Kliknij **Deploy**. Adres będzie w stylu `tablica-cloudflare.nazwa.workers.dev`.
4. **Od razu** wejdź tam na `/logowanie` i załóż konto korepetytora. Zakłada je pierwsza osoba, która tam wejdzie.

Każda zmiana w gałęzi `main` wdraża się sama. Konto i tablice zostają.

Własna domena: dodaj ją w Cloudflare, u rejestratora (np. home.pl) podmień serwery DNS na podane, a gdy będzie aktywna, w projekcie wybierz **Settings → Domains & Routes → Add → Custom domain**.

## Limity darmowego planu

100 tys. zapytań dziennie (20 wiadomości na żywo to jedno zapytanie), 100 tys. zapisów dziennie, 5 GB danych. Po przekroczeniu nic nie jest doliczane, tablica czeka do północy UTC. Obrazy są zmniejszane do ok. 5 MB. Usunięta tablica znika na dobre po 30 dniach.

## Na własnym komputerze

`npm install`, `npm start`, potem http://localhost:8787. Testy: `npm test`.
