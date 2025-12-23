# main.py
from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
import google.generativeai as genai
import os
import json
from datetime import datetime
from dotenv import load_dotenv
from typing import List, Dict
import logging
logging.basicConfig(level=logging.INFO)

load_dotenv()
app = FastAPI()

# Enable CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")
genai.configure(api_key=GEMINI_API_KEY)

# Use Flash for fast live analysis, Pro for deep post-meeting reasoning
live_model = genai.GenerativeModel('gemini-2.5-flash')
agent_model = genai.GenerativeModel('gemini-2.5-pro')

def save_log(room_id: str, entry: Dict):
    """Helper to append AI logs to a local JSON file for the 'Recall' memory."""
    directory = f"uploads/{room_id}"
    os.makedirs(directory, exist_ok=True)
    log_file = f"{directory}/meeting_logs.json"
    
    current_logs = []
    if os.path.exists(log_file):
        with open(log_file, "r") as f:
            try:
                current_logs = json.load(f)
            except:
                pass # corrupted file
    
    current_logs.append(entry)
    with open(log_file, "w") as f:
        json.dump(current_logs, f, indent=2)

@app.post("/upload-chunk")
async def upload_chunk(
    file: UploadFile = File(...),
    chunk_index: int = Form(...),
    room_id: str = Form(...),
    type: str = Form(...)
):
    directory = f"uploads/{room_id}"
    os.makedirs(directory, exist_ok=True)
    file_location = f"{directory}/{type}_{chunk_index}.webm"
    with open(file_location, "wb") as buffer:
        buffer.write(await file.read())
    return {"status": "saved", "filename": file_location}

@app.post("/analyze-context")
async def analyze_context(
    screenshot: UploadFile = File(...),
    prompt_context: str = Form(...),
    room_id: str = Form(...) # Added room_id to save context
):
    logging.info(f"Received analysis request for room {room_id}")
    logging.info(f"Context length: {len(prompt_context)}")
    image_bytes = await screenshot.read()
    
    # Prompt for Live Analysis
    prompt = [
        "You are watching a screen share. Analyze this specific frame.",
        f"Context: {prompt_context}",
        "Output a single sentence observation of what is broken, working, or being discussed."
    ]
    
    try:
        response = live_model.generate_content([
            {'mime_type': 'image/jpeg', 'data': image_bytes}, 
            prompt[0], prompt[1], prompt[2]
        ])
        
        analysis_text = response.text
        
        # SAVE TO MEMORY (The "Recall" feature)
        save_log(room_id, {
            "timestamp": datetime.now().isoformat(),
            "type": "visual_analysis",
            "context": prompt_context,
            "ai_observation": analysis_text
        })
        
        return {"analysis": analysis_text}
    except Exception as e:
        return {"analysis": "Error analyzing frame."}

@app.post("/generate-summary")
async def generate_summary(room_id: str = Form(...)):
    """
    The Agent Node.
    Reads the meeting history (logs) and synthesizes a structured report.
    """
    directory = f"uploads/{room_id}"
    log_file = f"{directory}/meeting_logs.json"
    
    if not os.path.exists(log_file):
        return {"error": "No meeting data found to analyze."}

    with open(log_file, "r") as f:
        logs = json.load(f)

    # Prepare context for the Agent
    log_text = json.dumps(logs, indent=2)
    
    # LangGraph-style Node Logic (Synthesis + Action)
    prompt = f"""
    You are an AI Project Manager Agent. I will provide you with a log of 'Visual Events' and observations from a software engineering video call.
    
    Your goal is to synthesize this into a structured JSON report.
    
    LOGS:
    {log_text}
    
    INSTRUCTIONS:
    1. Identify the core topic of the meeting.
    2. Extract specific bugs or features discussed based on the visual logs.
    3. Determine sentiment (Positive/Neutral/Frustrated).
    4. Draft a 'Jira Ticket' description for the main issue found.

    OUTPUT JSON FORMAT ONLY:
    {{
        "title": "Meeting Title",
        "summary": "2 sentence summary...",
        "bugs": ["bug 1", "bug 2"],
        "action_items": ["item 1", "item 2"],
        "jira_draft": "Title: ... Description: ...",
        "sentiment": "Neutral"
    }}
    """
    
    try:
        response = agent_model.generate_content(prompt)
        # Clean markdown formatting if Gemini adds it
        cleaned_response = response.text.replace("```json", "").replace("```", "")
        return json.loads(cleaned_response)
    except Exception as e:
        print(e)
        return {"error": "Failed to generate summary"}