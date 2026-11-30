"""Timeline: events become entries, visibility follows project access, cursor pagination."""

from modules.timeline.backend.domain import describe


def test_describe_generic_and_phrased():
    assert describe("task.completed", {"title": "Ship it"}) == ("completed task “Ship it”", "check-square")
    assert describe("project.status_changed", {"name": "X", "to": "active"})[0] == "moved “X” to active"
    assert describe("invoice.sent", {})[0] == "sent a invoice"


async def test_events_project_into_timeline_with_visibility(api, make_user, dispatcher):
    owner, member = await make_user("own"), await make_user("mem")
    org = await api.create_org(owner, "Timeline Org")
    ws = await api.create_workspace(owner, "TL Office", org_id=org["id"], modules=["projects"])
    assert "timeline" in ws["modules"]  # system module auto-enabled
    await api.join(member, org["join_code"]["code"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201, json={"user_id": str(member.id)})
    base = f"/api/v1/workspaces/{ws['id']}/projects"
    await api.req("POST", base, owner, 201, json={"name": "Secret Project"})
    await dispatcher.drain()

    mine = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", owner, 200)
    summaries = [e["summary"] for e in mine["items"]]
    assert "created project “Secret Project”" in summaries
    assert "created this workspace" in summaries
    theirs = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", member, 200)
    assert "created project “Secret Project”" not in [e["summary"] for e in theirs["items"]]

    page1 = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline?limit=1", owner, 200)
    assert page1["next_cursor"]
    page2 = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline?limit=1&cursor={page1['next_cursor']}", owner, 200)
    assert page2["items"][0]["id"] != page1["items"][0]["id"]

    await dispatcher.drain()  # idempotent re-run creates no duplicates
    again = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", owner, 200)
    assert len(again["items"]) == len(mine["items"])


async def test_outsider_gets_404(api, make_user):
    owner, outsider = await make_user("o"), await make_user("x")
    ws = await api.create_workspace(owner, "Private TL")
    await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", outsider, 404)


async def test_private_entries_only_visible_to_owner(api, make_user, dispatcher, engine):
    from aayama_api.sdk import publish
    owner, member = await make_user("own"), await make_user("mem")
    org = await api.create_org(owner, "Private TL Org")
    ws = await api.create_workspace(owner, "Private TL", org_id=org["id"])
    await api.join(member, org["join_code"]["code"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201, json={"user_id": str(member.id)})
    import uuid
    async with engine.begin() as conn:
        await publish(conn, "mail.logged", {"mail_id": str(uuid.uuid4()), "title": "Secret subject",
                                            "_visible_to": str(owner.id)},
                      workspace_id=uuid.UUID(ws["id"]), actor_id=owner.id)
    await dispatcher.drain()
    mine = [e["summary"] for e in (await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", owner, 200))["items"]]
    theirs = [e["summary"] for e in (await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", member, 200))["items"]]
    assert any("Secret subject" in s for s in mine)
    assert not any("Secret subject" in s for s in theirs)
