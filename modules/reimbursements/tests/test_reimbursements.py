"""Reimbursements: approval flow, visibility, own-claim guard, pay → one money transaction, workspace-type guard."""

from __future__ import annotations

import uuid

from aayama_api.sdk import fetch_all, fetch_val
from modules.reimbursements.backend import domain


def base(ws):
    return f"/api/v1/workspaces/{ws['id']}/reimbursements"


async def setup(api, make_user):
    manager, alice, bob = await make_user("mgr"), await make_user("alice"), await make_user("bob")
    org = await api.create_org(manager, "Claims Org")
    ws = await api.create_workspace(manager, f"Office {uuid.uuid4().hex[:4]}", org_id=org["id"],
                                    modules=["reimbursements", "projects"])
    assert "money" in ws["modules"]  # required module auto-enabled
    for u in (alice, bob):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", manager, 201,
                      json={"user_id": str(u.id), "role": "editor"})
    return manager, alice, bob, ws


def test_transitions():
    assert domain.next_status("draft", "submit") == "submitted"
    assert domain.next_status("rejected", "submit") == "submitted"
    assert domain.next_status("submitted", "approve") == "approved"
    assert domain.next_status("approved", "pay") == "paid"
    for cur, action in [("draft", "approve"), ("submitted", "pay"), ("paid", "reject"), ("approved", "submit")]:
        try:
            domain.next_status(cur, action)
        except domain.TransitionError:
            continue
        raise AssertionError(f"{cur} -> {action} should fail")


async def test_full_flow_pays_once_into_money(api, make_user, engine):
    manager, alice, _bob, ws = await setup(api, make_user)
    claim = await api.req("POST", f"{base(ws)}/claims", alice, 201, json={
        "title": "Client taxi", "amount_minor": 45000, "category": "Transport", "spent_on": "2026-11-20"})
    assert claim["status"] == "draft" and claim["currency"] == "INR" and claim["can_edit"]
    # drafts are private to the claimant
    await api.req("GET", f"{base(ws)}/claims/{claim['id']}", manager, 404)
    await api.req("POST", f"{base(ws)}/claims/{claim['id']}/submit", alice, 200)
    queue = await api.req("GET", f"{base(ws)}/claims?scope=approvals", manager, 200)
    assert [c["id"] for c in queue["items"]] == [claim["id"]] and queue["items"][0]["can_approve"]
    # cannot pay before approval
    await api.req("POST", f"{base(ws)}/claims/{claim['id']}/pay", manager, 409)
    approved = await api.req("POST", f"{base(ws)}/claims/{claim['id']}/approve", manager, 200, json={"note": "ok"})
    assert approved["status"] == "approved" and approved["decided_by"]["id"] == str(manager.id)
    paid = await api.req("POST", f"{base(ws)}/claims/{claim['id']}/pay", manager, 200)
    assert paid["status"] == "paid" and paid["transaction_id"]
    await api.req("POST", f"{base(ws)}/claims/{claim['id']}/pay", manager, 409)  # no double pay

    txs = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/money/transactions", manager, 200)
    ours = [t for t in txs["items"] if t["source_ref"] == f"reimbursement:{claim['id']}"]
    assert len(ours) == 1 and ours[0]["kind"] == "expense" and ours[0]["amount_minor"] == 45000
    assert ours[0]["id"] == paid["transaction_id"] and ours[0]["category"] == "Transport"

    async with engine.begin() as conn:
        types = [r["type"] for r in await fetch_all(
            conn, "select type from core.outbox where workspace_id = :w and type like 'reimbursement.%' order by occurred_at",
            w=uuid.UUID(ws["id"]))]
        notes = await fetch_val(conn, "select count(*) from core.notifications where user_id = :u "
                                      "and type like 'reimbursement.%'", u=alice.id)
    assert types == ["reimbursement.submitted", "reimbursement.approved", "reimbursement.paid"]
    assert notes == 2  # approved + paid


async def test_claimant_cannot_approve_own_claim(api, make_user):
    manager, *_rest, ws = await setup(api, make_user)
    claim = await api.req("POST", f"{base(ws)}/claims", manager, 201, json={
        "title": "My lunch", "amount_minor": 1000, "spent_on": "2026-11-20", "submit": True})
    assert claim["status"] == "submitted" and not claim["can_approve"]
    r = await api.req("POST", f"{base(ws)}/claims/{claim['id']}/approve", manager, 403)
    assert "own claim" in r["detail"]


async def test_members_see_only_their_claims(api, make_user):
    _manager, alice, bob, ws = await setup(api, make_user)
    a = await api.req("POST", f"{base(ws)}/claims", alice, 201, json={
        "title": "Alice hotel", "amount_minor": 900000, "spent_on": "2026-11-20", "submit": True})
    await api.req("GET", f"{base(ws)}/claims/{a['id']}", bob, 404)
    for scope in ("mine", "approvals", "payable", "all"):
        page = await api.req("GET", f"{base(ws)}/claims?scope={scope}", bob, 200)
        assert page["items"] == []
    # editors cannot approve or pay
    await api.req("POST", f"{base(ws)}/claims/{a['id']}/approve", bob, 404)
    await api.req("POST", f"{base(ws)}/claims/{a['id']}/pay", bob, 403)
    # bob can't edit or delete alice's claim
    await api.req("PATCH", f"{base(ws)}/claims/{a['id']}", bob, 404, json={"title": "x"})


async def test_project_lead_can_approve_project_claims(api, make_user):
    manager, alice, bob, ws = await setup(api, make_user)
    proj = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", manager, 201, json={"name": "Launch"})
    pm = f"/api/v1/workspaces/{ws['id']}/projects/{proj['id']}/members"
    await api.req("POST", pm, manager, 201, json={"user_id": str(alice.id), "role": "contributor"})
    await api.req("POST", pm, manager, 201, json={"user_id": str(bob.id), "role": "lead"})
    claim = await api.req("POST", f"{base(ws)}/claims", alice, 201, json={
        "title": "Launch snacks", "amount_minor": 5000, "spent_on": "2026-11-20", "project_id": proj["id"],
        "submit": True})
    queue = await api.req("GET", f"{base(ws)}/claims?scope=approvals", bob, 200)
    assert [c["id"] for c in queue["items"]] == [claim["id"]]
    await api.req("POST", f"{base(ws)}/claims/{claim['id']}/reject", bob, 422, json={"note": " "})
    rejected = await api.req("POST", f"{base(ws)}/claims/{claim['id']}/reject", bob, 200, json={"note": "No receipt"})
    assert rejected["status"] == "rejected" and rejected["decision_note"] == "No receipt"
    # a lead cannot pay (workspace managers only)
    await api.req("POST", f"{base(ws)}/claims/{claim['id']}/pay", bob, 403)
    # claimant fixes it and resubmits
    await api.req("PATCH", f"{base(ws)}/claims/{claim['id']}", alice, 200, json={"title": "Launch snacks (receipt)"})
    again = await api.req("POST", f"{base(ws)}/claims/{claim['id']}/submit", alice, 200)
    assert again["status"] == "submitted" and again["decided_by"] is None


async def test_receipts_use_signed_urls(api, make_user):
    _manager, alice, bob, ws = await setup(api, make_user)
    claim = await api.req("POST", f"{base(ws)}/claims", alice, 201, json={
        "title": "Train", "amount_minor": 1200, "spent_on": "2026-11-20"})
    await api.req("POST", f"{base(ws)}/claims/{claim['id']}/receipt", alice, 422,
                  json={"filename": "x.exe", "mime_type": "application/x-msdownload", "size_bytes": 10})
    await api.req("POST", f"{base(ws)}/claims/{claim['id']}/receipt", alice, 422,
                  json={"filename": "big.pdf", "mime_type": "application/pdf", "size_bytes": 26 * 1024 * 1024})
    up = await api.req("POST", f"{base(ws)}/claims/{claim['id']}/receipt", alice, 200,
                       json={"filename": "ticket.pdf", "mime_type": "application/pdf", "size_bytes": 2048})
    assert up["path"].startswith(f"{ws['id']}/reimbursements/") and up["path"].endswith("ticket.pdf")
    link = await api.req("GET", f"{base(ws)}/claims/{claim['id']}/receipt", alice, 200)
    assert link["url"] and link["filename"] == "ticket.pdf"
    await api.req("GET", f"{base(ws)}/claims/{claim['id']}/receipt", bob, 404)


async def test_validation_and_guards(api, make_user):
    manager, alice, _bob, ws = await setup(api, make_user)
    for bad in (4.5, "4500", 0):
        await api.req("POST", f"{base(ws)}/claims", alice, 422,
                      json={"title": "x", "amount_minor": bad, "spent_on": "2026-11-20"})
    await api.req("POST", f"{base(ws)}/claims", alice, 422,
                  json={"title": "x", "amount_minor": 100, "currency": "RUPEE", "spent_on": "2026-11-20"})
    # module only exists for organisation workspaces
    personal = await api.create_workspace(manager, "Just Me")
    r = await api.req("PUT", f"/api/v1/workspaces/{personal['id']}/modules/reimbursements", manager, 422,
                      json={"enabled": True})
    assert "not available" in r["detail"]
    await api.req("GET", f"/api/v1/workspaces/{personal['id']}/reimbursements/claims", manager, 404)
    # disabling money cascades to reimbursements
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/money", manager, 200, json={"enabled": False})
    r = await api.req("GET", f"{base(ws)}/claims", alice, 404)
    assert r["type"].endswith("module-disabled")


async def test_summary_widget_counts(api, make_user):
    manager, alice, _bob, ws = await setup(api, make_user)
    await api.req("POST", f"{base(ws)}/claims", alice, 201, json={
        "title": "Cab", "amount_minor": 30000, "spent_on": "2026-11-20", "submit": True})
    s_mgr = await api.req("GET", f"{base(ws)}/summary", manager, 200)
    s_alice = await api.req("GET", f"{base(ws)}/summary", alice, 200)
    assert s_mgr["awaiting_my_approval"] == 1 and s_alice["awaiting_my_approval"] == 0
    assert s_alice["my_pending"] == 1 and s_alice["my_pending_minor"] == 30000
