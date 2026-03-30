@echo off  
title Nova Vertex Proxy (Node.js)  
cd /d %~dp0  
echo Installing Node dependencies...  
call npm install  
echo Starting Proxy Server...  
npm start  
pause 
