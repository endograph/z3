# Z3 development

`main` contains the application and the tools in this directory. Branch from
`main` and make ordinary commits. Keep the original `foxnet: <name>` subjects
reserved for the historical build components. New features can span commits.

- [Builds and upstream updates](docs/patches.md)
- [Sharing a commons with other people](../docs/user/share-with-people.md)
- [Guest links](../docs/user/guest-links.md)

To track upstream after cloning, run these commands at the repository root.

```sh
git remote add upstream https://github.com/pingdotgg/t3code.git
git remote set-url --push upstream DISABLED
git fetch upstream --tags
```

For private build settings, copy [the example](.env.example) to `z3/.env`.
The application's root `.env` has a separate purpose. Leave signing and
deployment settings out of it.

The former tools-only history lives on `archive/tools-main`. Links at the
original script, desktop and documentation paths keep existing automation
working. The tools in this directory retain their [MIT license](LICENSE).
